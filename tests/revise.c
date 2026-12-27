// A binary journal with late corrections. Two readers of the same file see
// the same bytes at independent offsets. Also keep both streams across stops.
#define _POSIX_C_SOURCE 200809L
#include <stdint.h>
#include <fcntl.h>
#include <unistd.h>
#include <sys/uio.h>
#ifdef __wasm__
#include <wasi/api.h>
#endif

enum { BLOCK = 262144, BATCH = 4096, ROUNDS = 4 };

static int noise(unsigned char *dst, int len) {
#ifdef __wasm__
    return __wasi_random_get(dst, len);
#else
    static uint32_t x = 77;
    while (len--) {
        x ^= x << 13; x ^= x >> 17; x ^= x << 5;
        *dst++ = x;
    }
    return 0;
#endif
}

int main(void) {
    int w = open("journal", O_RDWR|O_CREAT|O_EXCL, 0600);
    int r = open("journal", O_RDONLY);
    int a = open("journal", O_WRONLY|O_APPEND);
    if (w < 0 || r < 0 || a < 0) return 1;
    unsigned char data[BATCH], zero[BATCH] = {0};
    for (int i = 0; i < 21*BLOCK; i += BATCH) {
        if (noise(data, BATCH)) return 2;
        // Raw entropy, repeated words and unevenly compressible lanes.
        if (i >= BLOCK && i < 2*BLOCK)
            for (int j = 0; j < BATCH; j++) data[j] = "north"[j%5];
        if (i >= 2*BLOCK && i < 3*BLOCK)
            for (int j = 2; j < BATCH; j += 4) data[j] = data[j+1] = 0;
        if (write(w, data, BATCH) != BATCH) return 3;
        if (i < BLOCK && (write(1, zero, BATCH) != BATCH || write(2, zero, BATCH) != BATCH)) return 4;
    }
    if (write(a, data, 321) != 321 || write(1, "?", 1) != 1) return 5;
    for (int turn = 0; turn < ROUNDS; ++turn) {
        unsigned char line[2], old[11], marker[11];
        if (read(0, line, 2) != 2 || line[1] != '\n' || noise(marker, 11)) return 6;
        // Read across two previous blocks, then overwrite across the same
        // boundary with a vectored write using the other descriptor.
        off_t at = (turn+1)*BLOCK - 3;
        if (lseek(r, at, SEEK_SET) != at || read(r, old, 11) != 11) return 7;
        for (int i = 0; i < 11; i++) marker[i] ^= old[i] ^ line[0];
        struct iovec pair[] = {{marker, 2}, {marker+2, 9}};
        if (lseek(w, at, SEEK_SET) != at || writev(w, pair, 2) != 11 ||
            lseek(r, 0, SEEK_CUR) != at + 11) return 8;
        // Discard old data, regrow without writing the hole, then append
        // through the original O_APPEND descriptor with a stale cursor.
        off_t cut = (17-turn)*BLOCK + (turn == 1 ? 0 : 31 + turn);
        off_t end = (20+turn)*BLOCK + turn;
        if (ftruncate(w, cut) || lseek(w, end, SEEK_SET) != end ||
            write(w, marker, 11) != 11 || write(a, line, 2) != 2) return 9;
        if (lseek(r, cut, SEEK_SET) != cut || read(r, data, BATCH) != BATCH) return 10;
        for (int i = 0; i < BATCH; i++) if (data[i]) return 11;
        if (write(1, line, 2) != 2 || write(2, marker, 11) != 11) return 12;
    }
    return close(r) || close(w) || close(a);
}
