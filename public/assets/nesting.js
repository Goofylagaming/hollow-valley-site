// Weekly nesting leaderboard (#54).
(function () {
  const { api } = window.HDS;
  const $ = (id) => document.getElementById(id);
  function fill(list, rows, empty, prize) {
    list.textContent = "";
    if (!rows.length) { const li = document.createElement("li"); li.textContent = empty; list.append(li); return; }
    rows.forEach((r, i) => {
      const li = document.createElement("li");
      li.textContent = `${r.name}: ${r.hatchlings} hatchling${r.hatchlings === 1 ? "" : "s"}${prize(r, i)}`;
      list.append(li);
    });
  }
  api("/api/nesting-leaderboard").then((data) => {
    if (!data.enabled) { $("nesting-intro").textContent = "The nesting leaderboard opens soon."; return; }
    const ends = new Date(data.week.to).toLocaleString([], { weekday: "long", hour: "numeric", minute: "2-digit" });
    const prizes = data.prizes.map((p, i) => `${i + 1}${["st", "nd", "rd"][i] || "th"}: ${p.toLocaleString()}`).join(", ");
    $("nesting-intro").textContent = `Each hatchling you raise this week counts. Hatching your own next dinosaur doesn't. Prizes (Valley Coin) ${prizes}, for at least ${data.minHatchlings} hatchlings. The week ends ${ends}.`;
    $("nesting-body").hidden = false;
    fill($("nesting-week"), data.rows, "No hatchlings yet this week.", (_r, i) => (data.prizes[i] ? ` · ${data.prizes[i].toLocaleString()} coins if it holds` : ""));
    const paid = new Map((data.lastWeekPrizes || []).map((p) => [p.rank, p.amount]));
    fill($("nesting-last"), data.lastWeek, "Nobody nested last week.", (_r, i) => (paid.has(i + 1) ? ` · won ${paid.get(i + 1).toLocaleString()} coins` : ""));
  }).catch(() => { $("nesting-intro").textContent = "The nesting leaderboard couldn't load right now."; });
})();
