// Playtest accounts in the game: checks the signed pass at start and sends play stats.
// DRAFT written without the project at hand: fit names and the module API macro on the PC.
#pragma once
#include "CoreMinimal.h"
#include "Subsystems/GameInstanceSubsystem.h"
#include "Containers/Ticker.h"
#include "PBPlaytestGate.generated.h"

// 0 = the game starts for everyone and only testers with a pass send stats (safe default).
// 1 = no valid pass, no game. Turn on only for the build Goofy releases as "accounts only".
#ifndef PB_PLAYTEST_GATE
#define PB_PLAYTEST_GATE 0
#endif

UCLASS()
class UPBPlaytestGate : public UGameInstanceSubsystem
{
    GENERATED_BODY()
public:
    virtual void Initialize(FSubsystemCollectionBase& Collection) override;
    virtual void Deinitialize() override;

    // Game code fills in the whole numbers the studio page shows. Allowed names: stage, worldTier,
    // island, land, hunterLevel, totalSkillLevel, questsDone, worldTasksDone, storyChapter,
    // bossesBeaten, companions, deaths. Anything else is dropped by the server.
    TFunction<void(TMap<FString, int32>&)> GatherSummary;

    bool HasPass() const { return bPassOk; }
    const FString& HunterName() const { return PassHunterName; }

private:
    void Send(const TCHAR* Event);
    bool Tick(float Delta);

    FString PassText;
    FString PassHunterName;
    bool bPassOk = false;
    double LastReportSeconds = 0;
    FTSTicker::FDelegateHandle TickHandle;
};
