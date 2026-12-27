// Stress short writes to both streams and a regular file. A second descriptor
// appends at the shared end, even after truncation and regrowth via the first.
#include <fcntl.h>
#include <unistd.h>
#include <sys/uio.h>

enum { COUNT = 513, LIMIT = 16*1024*1024 };

int main(void) {
    int a = open("history", O_RDWR|O_CREAT, 0600);
    int b = open("history", O_WRONLY|O_APPEND);
    if (a < 0 || b < 0) return 1;
    if (write(a, "abc", 3) != 3 || write(a, "xy", 2) != 2) return 2;
    if (ftruncate(a, 3) || ftruncate(a, 5)) return 3;
    if (lseek(a, 7, SEEK_SET) != 7 || write(a, "!", 1) != 1) return 4;
    if (lseek(b, 0, SEEK_SET) != 0 || write(b, "Q", 1) != 1) return 5;
    struct iovec pair[] = {{"ab", 2}, {"c", 1}};
    for (int i = 0; i < COUNT; i++) {
        if (writev(1, pair, 2) != 3 || write(2, "d", 1) != 1 ||
            writev(b, pair, 2) != 3) return 6;
    }
    if (lseek(a, 0, SEEK_CUR) != 8 || lseek(b, 0, SEEK_CUR) != 9 + 3*COUNT) return 7;
    char answer[2];
    if (read(0, answer, 2) != 2 || answer[0] != '=') return 8;
    if (ftruncate(a, LIMIT - 4*COUNT)) return 9;
    // Overwrites do not increase usage. Appends to any of the three do.
    if (write(a, "X", 1) != 1) return 10;
    // Suspend again with exactly 16 MiB in use. The next branch must charge
    // the restored files and streams and must still allow in-place writes.
    if (read(0, answer, 2) != 2 || write(a, "Y", 1) != 1) return 11;
    if (answer[0] == 'T') {
        if (ftruncate(a, 10) || read(0, answer, 2) != 2) return 15;
        if (lseek(a, 11, SEEK_SET) != 11 || write(a, answer, 1) != 1) return 16;
    }
    if (answer[0] == 'F' && write(b, "x", 1) != 1) return 12;
    if (answer[0] == 'O' && write(1, "x", 1) != 1) return 13;
    if (answer[0] == 'E' && write(2, "x", 1) != 1) return 14;
    return 0;
}
