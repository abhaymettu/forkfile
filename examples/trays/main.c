// One physical system, three consecutive collection windows. The input
// describes the arriving load. Its file is consumed before the first tray.
#include <stdio.h>
#include <unistd.h>
#include <wasi/api.h>
#include "../decision.h"
#define PHYSAC_NO_THREADS
#define PHYSAC_STANDALONE
#define PHYSAC_IMPLEMENTATION
#define PHYSAC_STATIC
#include "../hopper/physac.h"

enum { COUNT = 12, SETTLE = 1300, WINDOW = 560 };
static PhysicsBody ball[COUNT];

static PhysicsBody wall(float x, float y, float w, float h) {
    PhysicsBody b = CreatePhysicsBodyRectangle((Vector2){x, y}, w, h, 0);
    b->enabled = false;
    return b;
}

static void load(void) {
    unsigned char jitter[COUNT];
    FILE *source = fopen("load.csv", "r");
    if (!source || __wasi_random_get(jitter, COUNT)) exit(1);
    for (int i = 0; i < COUNT; i++) {
        Vector2 p;
        if (fscanf(source, "%f,%f", &p.x, &p.y) != 2) exit(1);
        p.x += (jitter[i] / 255.f - 0.5f) * 1.2f;
        ball[i] = CreatePhysicsBodyCircle(p, 4, 1);
    }
    if (fclose(source) || unlink("load.csv")) exit(1);
    puts("Load received. Twelve marbles settled above the gate.");
}

static int advance(FILE *log, int start, int duration) {
    for (int s = 1; s <= duration; s++) {
        PhysicsStep();
        if (s % 20) continue;
        for (int i = 0; i < COUNT; i++) {
            Vector2 p = ball[i]->position;
            if (!isfinite(p.x) || !isfinite(p.y)) exit(2);
            if (fprintf(log, "%d,%d,%.5f,%.5f\n", start+s, i, p.x, p.y) < 0) exit(2);
        }
    }
    if (fflush(log)) exit(2);
    int passed = 0;
    for (int i = 0; i < COUNT; i++) passed += ball[i]->position.y > 64;
    return passed;
}

static int choose(void) {
    char answer[ANSWER_SIZE];
    if (fgets(answer, sizeof answer, stdin)) {
        char *lf = strchr(answer, '\n');
        if (lf) {
            if (lf > answer && lf[-1] == '\r') --lf;
            *lf = 0;
            int move = amount(answer, "slide=");
            if (move >= 0 && move <= 14000) return move;
        }
    }
    fputs("Expected slide=0 through slide=14, up to three decimal places.\n", stderr);
    exit(3);
}

int main(void) {
    SetPhysicsTimeStep(1);
    SetPhysicsGravity(0, 0.14f);
    wall(-2, 30, 4, 80);
    wall(42, 30, 4, 80);
    PhysicsBody gate = wall(20, 60, 40, 4);
    load();
    FILE *log = fopen("positions.csv", "w");
    if (!log || fputs("step,id,x,y\n", log) < 0 || advance(log, 0, SETTLE)) return 2;
    int open = 0, passed = 0, trays[3];
    for (int i = 0; i < 3; i++) {
        int start = SETTLE + i*WINDOW;
        printf("Tray %d of 3 | step %d | gate %.3f | %d left. How much further?\n",
               i+1, start, open / 1000., COUNT-passed);
        if (fflush(stdout)) return 2;
        int move = choose();
        open += move;
        gate->position.x = 20 + open / 1000.f;
        // A small seeded lateral acceleration changes with each tray.
        unsigned char tilt;
        if (__wasi_random_get(&tilt, 1)) return 4;
        SetPhysicsGravity((tilt / 255.f - 0.5f) * 0.002f, 0.14f);
        int total = advance(log, start, WINDOW);
        trays[i] = total - passed;
        passed = total;
        printf("Moved %.3f. Tray %d collected %d.\n", move / 1000., i+1, trays[i]);
    }
    printf("Trays | %d, %d, %d | %d left in the hopper.\n", trays[0], trays[1], trays[2], COUNT-passed);
    if (fclose(log)) return 2;
    ClosePhysics();
    return 0;
}
