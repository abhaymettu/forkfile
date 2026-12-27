// A synthetic strip in a cooling bath, with a controllable electrical heater.
// One-second steps. Record every cell after every step. No restart interface.
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <fcntl.h>
#ifdef __wasm__
#include <wasi/api.h>
#endif

enum { CELLS = 256, WARM = 8188, PERIOD = 1024, SHIFTS = 8 };
static float field[2][CELLS], block[4][CELLS];
static unsigned elapsed, in_band, energy;

static void kicks(unsigned char *p) {
#ifdef __wasm__
    if (__wasi_random_get(p, CELLS)) exit(4);
#else
    // The ordinary native control uses the same stream as the virtual host.
    static uint32_t x = 19937;
    for (int i = 0; i < CELLS; i++) {
        x ^= x << 13; x ^= x >> 17; x ^= x << 5;
        p[i] = x & 255;
    }
#endif
}

static void evolve(int fd, unsigned seconds, int duty) {
    for (unsigned step = 0; step < seconds; step++) {
        unsigned char noise[CELLS];
        kicks(noise);
        float *a = field[elapsed % 2], *b = field[1 - elapsed % 2];
        for (int i = 0; i < CELLS; i++) {
            // Insulated ends, a cooler bath at the left, independent kicks.
            float left = a[i ? i-1 : i], right = a[i+1 == CELLS ? i : i+1];
            float bath = 8.0f + i / 64.0f;
            float diffusion = (left + right - 2.0f*a[i]) / 8.0f;
            float loss = (bath - a[i]) / 2048.0f;
            float fluctuation = (2*noise[i] - 255) / 8192.0f;
            b[i] = a[i] + diffusion + loss + duty / 10240.0f + fluctuation;
            if (b[i] >= 18 && b[i] <= 22) in_band++;
        }
        energy += duty;
        memcpy(block[step%4], b, sizeof(block[0]));
        if (step%4 == 3 && write(fd, block, sizeof(block)) != sizeof(block)) exit(5);
        elapsed++;
    }
}

static void summary(void) {
    float *a = field[elapsed%2], min = a[0], max = a[0], sum = 0;
    for (int i = 0; i < CELLS; i++) {
        if (a[i] < min) min = a[i];
        if (a[i] > max) max = a[i];
        sum += a[i];
    }
    printf("%u s | min %.2f mean %.2f max %.2f C | %u of %u cell-seconds in band | %u duty-seconds\n",
        elapsed, min, sum/CELLS, max, in_band, elapsed*CELLS, energy);
}

static int choose(void) {
    char answer[16];
    if (!fgets(answer, sizeof answer, stdin)) return -1;
    char *p = answer;
    int value = 0;
    while (*p >= '0' && *p <= '9') {
        value = 10*value + *p++ - '0';
        if (value > 100) return -1;
    }
    if (p == answer || p-answer > 3 || (p-answer > 1 && *answer == '0')) return -1;
    if (*p == '\r') p++;
    return *p == '\n' && !p[1] ? value : -1;
}

int main(int argc, char **argv) {
    unsigned warm = WARM;
    if (argc == 2 && !strcmp(argv[1],"extra")) warm += 4;
    else if (argc != 1) return 1;
    int fd = open("strip.f32", O_CREAT|O_EXCL|O_WRONLY, 0600);
    if (fd < 0) return 2;
    for (int i = 0; i < CELLS; i++) field[0][i] = 12;
    evolve(fd, warm, 50);
    for (int shift = 1; shift <= SHIFTS; shift++) {
        summary();
        printf("Interval %d/%d | next %d seconds | heater duty 0 to 100 percent?\n", shift, SHIFTS, PERIOD);
        if (fflush(stdout)) return 3;
        int duty = choose();
        if (duty < 0) {
            fputs("Expected a whole number from 0 through 100.\n", stderr);
            return 6;
        }
        printf("Selected %d percent.\n", duty);
        evolve(fd, PERIOD, duty);
    }
    summary();
    return close(fd) != 0;
}
