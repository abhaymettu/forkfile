// EPANET example network 1, hydraulic operation only. No simulation state export.
#include <stdio.h>
#include <stdlib.h>

#include "epanet2_2.h"
#include "../decision.h"

#define EN(call) do { int err = (call); if (err) { \
    fprintf(stderr, "%s returned %d\n", #call, err); exit(1); } } while(0)
enum { HOUR = 3600, WARM = 14 * 24 * HOUR, END = WARM + 3 * HOUR };

static double level(EN_Project p, int tank) {
    double head, elevation;
    EN(EN_getnodevalue(p, tank, EN_HEAD, &head));
    EN(EN_getnodevalue(p, tank, EN_ELEVATION, &elevation));
    return head - elevation;
}

static int dispatch(EN_Project p, int pump, int tank, int solves) {
    printf("Day 15, 00:00 | %d hydraulic solves in 336 hours | tank 2 %.4f ft\n",
           solves, level(p, tank));
    puts("Pump 9 for the next three hours? 0 stop, 1 run, a automatic");
    puts("READY");
    if (fflush(stdout)) return 2;
    char answer[ANSWER_SIZE];
    int ok = read_answer(answer);
    if (ok && !strcmp(answer, "a")) return 0;
    int preset = ok && (!strcmp(answer, "0") || !strcmp(answer, "1"));
    int speed = ok ? amount(answer, "speed=") : -1;
    if (!preset && (speed < 900 || speed > 1100)) {
        fputs("Expected 0, 1, a or speed=0.900 through speed=1.100 (up to 3 decimals).\n", stderr);
        return 2;
    }
    // Replace the two level-triggered controls only in the manual scenarios.
    EN(EN_setcontrolenabled(p, 1, 0));
    EN(EN_setcontrolenabled(p, 2, 0));
    if (preset) {
        EN(EN_setlinkvalue(p, pump, EN_STATUS, answer[0] - '0'));
    } else {
        EN(EN_setlinkvalue(p, pump, EN_SETTING, speed / 1000.0));
        printf("Pump 9 speed %.3f times nominal for three hours.\n", speed / 1000.0);
    }
    return 0;
}

int main(void) {
    EN_Project p;
    int tank, pump, junction, solves = 0;
    long now = 0, t, dt;
    double kwh = 0, gallons = 0;
    EN(EN_createproject(&p));
    EN(EN_open(p, "Net1.inp", "report.txt", ""));
    EN(EN_setstatusreport(p, 0));
    EN(EN_settimeparam(p, EN_DURATION, END));
    EN(EN_settimeparam(p, EN_HYDSTEP, 300));
    EN(EN_getnodeindex(p, "2", &tank));
    EN(EN_getnodeindex(p, "32", &junction));
    EN(EN_getlinkindex(p, "9", &pump));
    EN(EN_openH(p));
    EN(EN_initH(p, EN_NOSAVE));
    FILE *history = fopen("tank.csv", "w");
    if (!history || fprintf(history, "elapsed_seconds,tank_ft\n") < 0) return 5;
    for (;;) {
        if (now == WARM) {
            if (fflush(history)) return 5;
            if (dispatch(p, pump, tank, solves)) return 2;
            puts("seconds,tank_ft,pump_gpm,power_kw,junction32_psi");
        }
        EN(EN_runH(p, &t));
        if (t != now) return 3;
        solves++;
        if (now % HOUR == 0 || now >= WARM) {
            if (fprintf(history, "%ld,%.4f\n", now, level(p, tank)) < 0) return 5;
        }
        double flow = 0, kw = 0, pressure;
        if (now >= WARM) {
            EN(EN_getlinkvalue(p, pump, EN_FLOW, &flow));
            EN(EN_getlinkvalue(p, pump, EN_ENERGY, &kw));
            EN(EN_getnodevalue(p, junction, EN_PRESSURE, &pressure));
            printf("%ld,%.4f,%.4f,%.4f,%.4f\n", now - WARM,
                   level(p, tank), flow, kw, pressure);
        }
        if (now == END) break;
        EN(EN_nextH(p, &dt));
        if (dt <= 0 || (now < WARM && now + dt > WARM) || now + dt > END) return 4;
        gallons += flow * dt / 60.0;
        kwh += kw * dt / HOUR;
        now += dt;
    }
    printf("03:00 | tank 2 %.2f ft | %.0f US gal pumped | %.2f kWh\n",
           level(p, tank), gallons, kwh);
    if (fclose(history)) return 5;
    EN(EN_closeH(p));
    EN(EN_close(p));
    EN(EN_deleteproject(p));
    return 0;
}
