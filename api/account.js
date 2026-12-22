export default async function handler(req, res) {
  try {
    const API_KEY = process.env.API_KEY;
    const SECRET_KEY = process.env.SECRET_KEY;
    if (!API_KEY || !SECRET_KEY) {
      return res.status(500).json({ error: "Keys not found" });
    }

    const encoder = new TextEncoder();
    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      encoder.encode(SECRET_KEY.trim()),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );

    async function signedGet(path, params = "") {
      const query = `${params ? params + "&" : ""}timestamp=${Date.now()}&recvWindow=5000`;
      const sig = await crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(query));
      const sigHex = [...new Uint8Array(sig)]
        .map(b => b.toString(16).padStart(2, "0"))
        .join("");
      const resp = await fetch(`https://fapi.binance.com${path}?${query}&signature=${sigHex}`, {
        headers: { "X-MBX-APIKEY": API_KEY.trim() }
      });
      return await resp.json();
    }

    // 00:00 по Москве (UTC+3) для дневного PnL
    const MSK_OFFSET = 3 * 60 * 60 * 1000;
    const nowMSK = new Date(Date.now() + MSK_OFFSET);
    const startOfDayMSK = Date.UTC(
      nowMSK.getUTCFullYear(),
      nowMSK.getUTCMonth(),
      nowMSK.getUTCDate()
    ) - MSK_OFFSET;

    // 16 декабря 19:00 по Москве для общего PnL
    const TOTAL_START_MSK = Date.parse("2026-12-16T19:00:00+03:00");

    // 1. Аккаунт + Position Risk
    const [account, risk] = await Promise.all([
      signedGet("/fapi/v2/account"),
      signedGet("/fapi/v2/positionRisk").catch(() => null)
    ]);

    if (account && account.code && account.msg) {
      return res.status(account.code === -2015 ? 403 : 400).json(account);
    }

    // Добавляем markPrice и liquidationPrice к позициям
    if (Array.isArray(account.positions) && Array.isArray(risk)) {
      for (const p of account.positions) {
        let r = risk.find(x => x.symbol === p.symbol && x.positionSide === p.positionSide);
        if (!r) r = risk.find(x => x.symbol === p.symbol);
        p.markPrice = r ? parseFloat(r.markPrice || 0) : 0;
        p.liquidationPrice = r ? parseFloat(r.liquidationPrice || 0) : 0;
      }
    }

    // 2. Дневной PnL с 00:00 МСК
    let netIncomeDay = 0;
    try {
      const income = await signedGet("/fapi/v1/income", `startTime=${startOfDayMSK}&limit=1000`);
      if (Array.isArray(income)) {
        for (const item of income) {
          if (item.incomeType === "TRANSFER") continue;
          netIncomeDay += parseFloat(item.income || 0);
        }
      }
    } catch (e) {}

    // 3. Общий PnL с 16 декабря 19:00 МСК (с пагинацией)
    let totalIncomeSince = 0;
    try {
      for (let page = 1; page <= 5; page++) {
        const inc = await signedGet(
          "/fapi/v1/income",
          `startTime=${TOTAL_START_MSK}&limit=1000&page=${page}`
        );
        if (!Array.isArray(inc) || inc.length === 0) break;
        for (const item of inc) {
          if (item.incomeType === "TRANSFER") continue;
          totalIncomeSince += parseFloat(item.income || 0);
        }
        if (inc.length < 1000) break;
      }
    } catch (e) {
      // Запасной вариант без page, если Binance не принимает page
      try {
        const inc = await signedGet("/fapi/v1/income", `startTime=${TOTAL_START_MSK}&limit=1000`);
        if (Array.isArray(inc)) {
          for (const item of inc) {
            if (item.incomeType === "TRANSFER") continue;
            totalIncomeSince += parseFloat(item.income || 0);
          }
        }
      } catch (e2) {}
    }

    const unrealizedNow = parseFloat(account.totalUnrealizedProfit || 0);

    account.dailyPnl = netIncomeDay;
    account.realizedSince = totalIncomeSince;
    account.totalPnlSince = totalIncomeSince + unrealizedNow;
    account.sinceStart = "2026-12-16T19:00:00+03:00";

    res.status(200).json(account);
  } catch (err) {
    res.status(500).json({ error: "Ошибка", message: err?.message || String(err) });
  }
}
