// The one-shot drivers expect a single answer, with optional LF or CRLF, then EOF.
// Read the whole input so a bad value never degrades into a valid preset.
#include <stdio.h>
#include <string.h>

enum { ANSWER_SIZE = 32 };

static int read_answer(char answer[ANSWER_SIZE]) {
    int n = 0, ch;
    while ((ch = getchar()) != EOF) {
        if (!ch || n == ANSWER_SIZE - 1) return 0;
        answer[n++] = (char)ch;
    }
    if (ferror(stdin)) return 0;
    if (n && answer[n-1] == '\n') {
        --n;
        if (n && answer[n-1] == '\r') --n;
    }
    answer[n] = 0;
    return n != 0;
}

// Parse a nonnegative decimal in thousandths, or return -1. Up to two
// whole digits and three fractional digits. No rounding, units or exponents.
static int amount(const char *s, const char *key) {
    size_t n = strlen(key);
    if (strncmp(s, key, n) != 0) return -1;
    s += n;
    if (*s < '0' || *s > '9') return -1;
    int whole = *s++ - '0';
    if (*s >= '0' && *s <= '9') {
        if (!whole) return -1;
        whole = 10 * whole + (*s++ - '0');
    }
    int value = 1000 * whole;
    if (!*s) return value;
    if (*s++ != '.' || !*s) return -1;
    for (int place = 100; *s; place /= 10) {
        if (place == 0 || *s < '0' || *s > '9') return -1;
        value += place * (*s++ - '0');
    }
    return value;
}
