#include "PBPlaytestPass.h"
#include <cstdio>
#include <cstdlib>
#include <cstring>
int main(int argc, char** argv) {
    unsigned char key[32];
    for (int i = 0; i < 32; ++i) { unsigned v; sscanf(argv[1] + 2 * i, "%2x", &v); key[i] = (unsigned char)v; }
    PBPlaytest::FPass p;
    int r = (int)PBPlaytest::CheckPass(argv[2], key, atoll(argv[3]), p);
    printf("%d %s %s %lld\n", r, p.AccountId.c_str(), p.HunterName.c_str(), p.ExpiresUnix);
    return 0;
}
