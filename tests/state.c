// Inputs before and after the fork are deliberately independent. The three
// nonzero locals have to survive in different active calls. No checkpoint API.
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>
#include <fcntl.h>
#include <wasi/api.h>

#define REQUIRE(test) do { if (!(test)) { fprintf(stderr, "failed line %d\n", __LINE__); exit(9); } } while (0)
#define NOINLINE __attribute__((noinline))

static NOINLINE int decide(int depth, int x) {
    int held = x * 3 + depth;
    if (depth > 0) {
        int deeper = decide(depth - 1, held);
        return held * (1 + deeper);
    }
    puts("ready");
    fflush(stdout);
    int next = getchar();
    if (next == 'C') {
        // Off-menu input chosen by the test only after capture.
        for (int i = 0; i < 16; i++) {
            int byte = getchar();
            REQUIRE(byte != EOF);
            printf("%d ", held * byte + i);
        }
        puts("");
    } else REQUIRE(next == 'A' || next == 'B');
    return held + next;
}

int main(int argc, char **argv) {
    REQUIRE(argc == 2 && argv[1][0] == 'q' && getenv("HOME") == NULL);
    int x = getchar() - '0';
    REQUIRE(x > 0 && x < 10);
    // A fresh start against the captured filesystem cannot pass this point.
    int pass = open("once", O_RDONLY);
    char mark;
    REQUIRE(pass >= 0 && read(pass, &mark, 1) == 1 && mark == '!');
    REQUIRE(close(pass) == 0 && unlink("once") == 0);
    int a = open("stock", O_RDWR);
    int b = open("stock", O_RDONLY);
    char old;
    REQUIRE(a >= 0 && b >= 0 && read(a, &old, 1) == 1 && old == 'a');
    REQUIRE(lseek(b, 3, SEEK_SET) == 3);
    FILE *stream = fopen("notes", "a");
    REQUIRE(stream && fprintf(stream, "buffered %d\n", x) > 0);
    unsigned char random[8];
    __wasi_timestamp_t start, end;
    REQUIRE(__wasi_random_get(random, 4) == 0);
    REQUIRE(__wasi_clock_time_get(1, 1, &start) == 0);
    srand(random[2]);
    int prev = rand();
    volatile char *heap = malloc(400000);
    REQUIRE(heap);
    heap[399999] = old;
    size_t pages = __builtin_wasm_memory_size(0);
    printf("entered once %d\n", x);
    int score = decide(2, x);

    REQUIRE(heap[399999] == 'a' && __builtin_wasm_memory_size(0) == pages);
    REQUIRE(__wasi_random_get(random+4, 4) == 0);
    REQUIRE(__wasi_clock_time_get(1, 1, &end) == 0 && end == start + 1000000);
    REQUIRE(write(a, score % 2 ? "Y" : "N", 1) == 1);
    REQUIRE(read(b, &old, 1) == 1 && old == 'd');
    REQUIRE(lseek(a, 0, SEEK_CUR) == 2);
    REQUIRE(fprintf(stream, "%d %d %d %u %u\n", score, prev, rand(), random[2], random[6]) > 0);
    REQUIRE(fclose(stream) == 0);
    fprintf(stderr, "last %d\n", x);
    printf("score %d\n", score);
    free((void *)heap);
    close(a);
    close(b);
    return 0;
}
