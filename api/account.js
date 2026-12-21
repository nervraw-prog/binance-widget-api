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

    // Начало сегодняшнего дня по UTC (стандарт Binance)
    const now = new Date();
    const startOfDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());

    // Запрашиваем аккаунт и историю доходов/расходов за сегодня
    const [account, income] = await Promise.all([
      signedGet("/fapi/v2/account"),
      signedGet("/fapi/v1/income", `startTime=${startOfDay}&limit=1000`)
    ]);

    if (account && account.code && account.msg) {
      return res.status(account.code === -2015 ? 403 : 400).json(account);
    }

    // Считаем общий результат за день (без учёта переводов между счетами)
    let netIncome = 0;
    if (Array.isArray(income)) {
      for (const item of income) {
        if (item.incomeType === "TRANSFER") continue;
        netIncome += parseFloat(item.income || 0);
      }
    }

    const unrealized = parseFloat(account?.totalUnrealizedProfit || 0);
    // Общий дневной PnL = реализованный + комиссии + фандинг + текущий нереализованный
    account.dailyPnl = netIncome + unrealized;

    res.status(200).json(account);
  } catch (err) {
    res.status(500).json({ error: "Ошибка", message: err?.message || String(err) });
  }
}
