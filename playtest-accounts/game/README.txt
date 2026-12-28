Playtest accounts, game side (draft, written in the cloud without the project).

PBPlaytestPass.h/.cpp  Pass check with no engine types. Tested in the cloud against passes the
                       accounts server signs: valid, day 13, day 14 (expired), wrong key, changed
                       text, changed signature, future date, empty, junk. All gave the right answer.
PBPlaytestGate.h/.cpp  Unreal game instance subsystem: reads %LOCALAPPDATA%\Primalbound Playtest\pass.txt
                       (or -PlaytestPass=<file>), checks it, sends start / tick every 5 min / exit to
                       POST /api/playtest/progress with the pass in X-Playtest-Pass. NOT compiled yet.

On the PC: add to the game module (needs "HTTP", "Json" in the Build.cs), add the module's API macro
if the project uses one, fill GatherSummary from the save data, send the real build number as "build".
PB_PLAYTEST_GATE stays 0 until Goofy says testers may be locked to accounts.
Never run the game against Goofy's real save for this.
