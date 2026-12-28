// Primalbound playtest pass check. See PBPlaytestPass.cpp.
#pragma once
#include <string>

namespace PBPlaytest {

enum class EPassResult {
    Ok,
    Missing,     // no pass text at all: the tester has not logged in through the playtest app
    Unreadable,  // not a pass
    Forged,      // the signature is not ours
    Expired,     // older than the offline allowance: open the playtest app while online
    ClockWrong   // the pass is dated in the future: the PC clock is off
};

struct FPass {
    std::string AccountId;
    std::string HunterName;
    long long IssuedUnix = 0;
    long long ExpiresUnix = 0;
};

// publicKey is the 32 raw bytes from GET /api/playtest/pass-key.
EPassResult CheckPass(const std::string& pass, const unsigned char publicKey[32], long long nowUnix, FPass& out);

}  // namespace PBPlaytest
