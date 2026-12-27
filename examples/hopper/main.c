// A dispatch decision in an illustrative granular-flow simulation.
// Physac calculates contacts, friction and motion. No state export.
#include <stdio.h>
#include <wasi/api.h>
#include "../decision.h"
#define PHYSAC_NO_THREADS
#define PHYSAC_STANDALONE
#define PHYSAC_IMPLEMENTATION
#define PHYSAC_STATIC
#include "physac.h"

enum { COUNT = 12, SETTLE = 1300, WINDOW = 560 };
static PhysicsBody marble[COUNT];

static PhysicsBody barrier(float x, float y, float w, float h) {
    PhysicsBody b = CreatePhysicsBodyRectangle((Vector2){x, y}, w, h, 0);
    b->enabled = false;
    return b;
}

static int passed(void) {
    int n = 0;
    for (int i = 0; i < COUNT; i++) n += marble[i]->position.y > 64;
    return n;
}

static void trace(FILE *out, int step) {
    for (int i = 0; i < COUNT; i++) {
        Vector2 p = marble[i]->position;
        if (!isfinite(p.x) || !isfinite(p.y)) exit(4);
        fprintf(out, "%d,%d,%.5f,%.5f\n", step, i, p.x, p.y);
    }
}

int main(void) {
    // Drive Physac's fixed step directly. Its wall-clock wrapper uses a
    // platform timer and would advance at the speed of the recipient's CPU.
    SetPhysicsTimeStep(1);
    SetPhysicsGravity(0, 0.14f);
    barrier(-2, 30, 4, 80);
    barrier(42, 30, 4, 80);
    PhysicsBody gate = barrier(20, 60, 40, 4);
    unsigned char noise[COUNT];
    if (__wasi_random_get(noise, COUNT)) return 1;
    for (int i = 0; i < COUNT; i++) {
        float jitter = (noise[i] / 255.f - 0.5f) * 1.2f;
        Vector2 p = {5 + 10*(i%4) + jitter, 5 + 12*(i/4)};
        marble[i] = CreatePhysicsBodyCircle(p, 4, 1);
    }
    FILE *out = fopen("positions.csv", "w");
    if (!out) return 2;
    fputs("step,id,x,y\n", out);
    for (int s = 1; s <= SETTLE; s++) {
        PhysicsStep();
        if (s % 100 == 0) trace(out, s);
    }
    if (fflush(out) || passed()) return 3;
    printf("Step %d   %d marbles above the gate. A tray is about to pass.\n", SETTLE, COUNT);
    printf("How far should the gate slide for the next %d steps?\n", WINDOW);
    fflush(stdout);

    char answer[ANSWER_SIZE];
    int ok = read_answer(answer);
    int slide = ok ? amount(answer, "gate=") : -1;
    if (ok && !strcmp(answer, "0")) slide = 0;
    else if (ok && !strcmp(answer, "1")) slide = 14000;
    else if (ok && !strcmp(answer, "2")) slide = 42000;
    else if (slide >= 0 && slide <= 42000) printf("Gate slide %.3f units.\n", slide / 1000.0);
    else {
        fputs("Expected 0, 1, 2 or gate=0 through gate=42 (up to 3 decimals).\n", stderr);
        return 5;
    }
    gate->position.x += slide / 1000.0f;
    int first = 0;
    for (int s = 1; s <= WINDOW; s++) {
        PhysicsStep();
        if (s % 20 == 0) trace(out, SETTLE+s);
        if (!first && passed()) first = s;
    }
    if (fclose(out)) return 6;
    printf("Step %d   %d delivered, %d left in the hopper.\n", SETTLE+WINDOW, passed(), COUNT-passed());
    if (first) printf("First crossing after %d steps.\n", first);
    ClosePhysics();
    return 0;
}
