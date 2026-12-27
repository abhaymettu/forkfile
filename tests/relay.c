// Each question runs at a different depth. A decision can itself create
// another question. A read can split an answer or ask for more than one.
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <unistd.h>
#include <wasi/api.h>

static __attribute__((noinline)) unsigned ask(FILE *log, unsigned level, unsigned score) {
    unsigned char byte;
    __wasi_timestamp_t now;
    if (__wasi_random_get(&byte, 1) || __wasi_clock_time_get(1, 1, &now)) exit(2);
    unsigned local = score * 17 + byte + rand();
    printf("Question %u at %llu, code %u\n", level, (unsigned long long)now, local);
    if (fflush(stdout)) exit(3);
    char answer[80];
    int n = 0;
    do {
        if (n > sizeof(answer) - 4) exit(4);
        int got = read(0, answer + n, 3);
        if (got <= 0) exit(5);
        n += got;
    } while (answer[n-1] != '\n');
    answer[n] = 0;
    if (strchr(answer, '\n') != answer + n - 1) exit(6);
    for (int i = 0; i < n; i++) score = score * 31 + (unsigned char)answer[i];
    fprintf(log, "%u %u %s", level, score, answer); // Still buffered when we descend.
    if (strcmp(answer, "stop\n")) {
        if (level >= 12 || __builtin_wasm_memory_grow(0, 1) == (size_t)-1) exit(7);
        score = ask(log, level+1, score);
    }
    fprintf(stderr, "Returning from %u with %u\n", level, local);
    return score ^ local;
}

int main(void) {
    if (unlink("ticket")) return 1;
    FILE *log = fopen("history", "w");
    if (!log) return 1;
    srand(2309);
    printf("Final %u\n", ask(log, 1, 0));
    return fclose(log) != 0;
}
