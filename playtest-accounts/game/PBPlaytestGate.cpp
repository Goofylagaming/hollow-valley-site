#include "PBPlaytestGate.h"
#include "PBPlaytestPass.h"
#include "HttpModule.h"
#include "Interfaces/IHttpRequest.h"
#include "Misc/App.h"
#include "Misc/CommandLine.h"
#include "Misc/FileHelper.h"
#include "Misc/MessageDialog.h"
#include "Misc/Paths.h"
#include "HAL/PlatformMisc.h"
#include "Dom/JsonObject.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"

namespace
{
    // Where reports go, and the key that passes are signed with (GET /api/playtest/pass-key).
    // Both belong to the live accounts server; the key changes only if PLAYTEST_PASS_SEED does.
    const TCHAR* kServer = TEXT("https://playtest.primalboundgame.com");
    const unsigned char kPassKey[32] = {
        0x10, 0x87, 0x1b, 0xa6, 0x79, 0xe9, 0x32, 0xba, 0xb6, 0x45, 0xe8, 0x6f, 0x15, 0x47, 0x3b, 0x1f,
        0x9a, 0xef, 0x86, 0x28, 0xac, 0xbb, 0x13, 0xed, 0x8d, 0x19, 0x7b, 0x19, 0x50, 0x6c, 0x29, 0x92 };
    const float kReportEverySeconds = 300.f;

    // The tester app saves the pass in its own folder. -PlaytestPass=<file> is for tests.
    FString PassFile()
    {
        FString Path;
        if (FParse::Value(FCommandLine::Get(), TEXT("PlaytestPass="), Path)) return Path;
        return FPaths::Combine(FPlatformMisc::GetEnvironmentVariable(TEXT("LOCALAPPDATA")), TEXT("Primalbound Playtest"), TEXT("pass.txt"));
    }

    FText Reason(PBPlaytest::EPassResult Result)
    {
        switch (Result)
        {
        case PBPlaytest::EPassResult::Missing:
            return NSLOCTEXT("PBPlaytest", "Missing", "This playtest needs a Primalbound playtest account.\n\nStart the game from the Primalbound Playtest app and log in with the email you signed up with.");
        case PBPlaytest::EPassResult::Expired:
            return NSLOCTEXT("PBPlaytest", "Expired", "Your playtest pass has run out.\n\nOpen the Primalbound Playtest app while you are online. It renews the pass for another 14 days.");
        case PBPlaytest::EPassResult::ClockWrong:
            return NSLOCTEXT("PBPlaytest", "Clock", "Your PC's date looks wrong, so the playtest pass could not be checked.\n\nSet the date and time, then start the game again.");
        default:
            return NSLOCTEXT("PBPlaytest", "Bad", "Your playtest pass could not be read.\n\nOpen the Primalbound Playtest app and log in again.");
        }
    }
}

void UPBPlaytestGate::Initialize(FSubsystemCollectionBase& Collection)
{
    Super::Initialize(Collection);
#if WITH_EDITOR
    return;  // never in the editor
#else
    FFileHelper::LoadFileToString(PassText, *PassFile());
    PassText.TrimStartAndEndInline();

    PBPlaytest::FPass Pass;
    const PBPlaytest::EPassResult Result = PBPlaytest::CheckPass(
        std::string(TCHAR_TO_UTF8(*PassText)), kPassKey, FDateTime::UtcNow().ToUnixTimestamp(), Pass);
    bPassOk = Result == PBPlaytest::EPassResult::Ok;
    PassHunterName = UTF8_TO_TCHAR(Pass.HunterName.c_str());
    UE_LOG(LogTemp, Log, TEXT("Playtest pass: %s"), bPassOk ? TEXT("ok") : TEXT("none or not valid"));

#if PB_PLAYTEST_GATE
    if (!bPassOk)
    {
        FMessageDialog::Open(EAppMsgType::Ok, Reason(Result));
        FPlatformMisc::RequestExit(false);
        return;
    }
#endif
    if (!bPassOk) return;

    LastReportSeconds = FPlatformTime::Seconds();
    Send(TEXT("start"));
    TickHandle = FTSTicker::GetCoreTicker().AddTicker(FTickerDelegate::CreateUObject(this, &UPBPlaytestGate::Tick), kReportEverySeconds);
#endif
}

void UPBPlaytestGate::Deinitialize()
{
    if (TickHandle.IsValid())
    {
        FTSTicker::GetCoreTicker().RemoveTicker(TickHandle);
        Send(TEXT("exit"));  // best effort: the process may end before it leaves
    }
    Super::Deinitialize();
}

bool UPBPlaytestGate::Tick(float)
{
    Send(TEXT("tick"));
    return true;
}

void UPBPlaytestGate::Send(const TCHAR* Event)
{
    if (!bPassOk) return;
    const double Now = FPlatformTime::Seconds();
    const int32 Played = FMath::Clamp(FMath::RoundToInt32(Now - LastReportSeconds), 0, 900);
    LastReportSeconds = Now;

    TSharedRef<FJsonObject> Body = MakeShared<FJsonObject>();
    Body->SetStringField(TEXT("event"), Event);
    Body->SetStringField(TEXT("version"), FApp::GetProjectVersion());  // swap for the game's own version and build number
    Body->SetNumberField(TEXT("playSeconds"), Played);
    if (GatherSummary)
    {
        TMap<FString, int32> Numbers;
        GatherSummary(Numbers);
        TSharedRef<FJsonObject> Summary = MakeShared<FJsonObject>();
        for (const TPair<FString, int32>& Pair : Numbers) Summary->SetNumberField(Pair.Key, Pair.Value);
        Body->SetObjectField(TEXT("summary"), Summary);
    }
    FString Text;
    FJsonSerializer::Serialize(Body, TJsonWriterFactory<>::Create(&Text));

    // Fire and forget: a failed report never interrupts play. The pass is the only identity sent.
    TSharedRef<IHttpRequest, ESPMode::ThreadSafe> Request = FHttpModule::Get().CreateRequest();
    Request->SetURL(FString(kServer) + TEXT("/api/playtest/progress"));
    Request->SetVerb(TEXT("POST"));
    Request->SetHeader(TEXT("Content-Type"), TEXT("application/json"));
    Request->SetHeader(TEXT("X-Playtest-Pass"), PassText);
    Request->SetContentAsString(Text);
    Request->SetTimeout(15.f);
    Request->ProcessRequest();
}
