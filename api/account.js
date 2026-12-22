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

    async function signedGetSapi(path, params = "") {
      const query = `${params ? params + "&" : ""}timestamp=${Date.now()}&recvWindow=5000`;
      const sig = await crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(query));
      const sigHex = [...new Uint8Array(sig)]
        .map(b => b.toString(16).padStart(2, "0"))
        .join("");
      const resp = await fetch(`https://api.binance.com${path}?${query}&signature=${sigHex}`, {
        headers: { "X-MBX-APIKEY": API_KEY.trim() }
      });
      return await resp.json();
    }

    const now = new Date();
    const startOfDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());

    // 1. Текущий аккаунт
    const account = await signedGet("/fapi/v2/account");
    if (account && account.code && account.msg) {
      return res.status(account.code === -2015 ? 403 : 400).json(account);
    }

    // 2. Снимок аккаунта на начало дня (ищем вчерашний снимок)
    let startWalletBalance = null;
    try {
      // Запрашиваем снимки за последние 2 дня
      const snapshot = await signedGetSapi(
        "/sapi/v1/accountSnapshot",
        `type=FUTURES&limit=2&startTime=${startOfDay - 86400000}&endTime=${startOfDay}`
      );
      if (snapshot && snapshot.snapshotVos && snapshot.snapshotVos.length > 0) {
        // Берём снимок, который ближе всего к 00:00 UTC
        let best = null;
        let bestDiff = Infinity;
        for (const item of snapshot.snapshotVos) {
          const diff = Math.abs(item.updateTime - startOfDay);
          if (diff < bestDiff) {
            bestDiff = diff;
            best = item;
          }
        }
        if (best && best.data && best.data.assets) {
          const usdtAsset = best.data.assets.find(a => a.asset === "USDT");
          if (usdtAsset) {
            startWalletBalance = parseFloat(usdtAsset.walletBalance || 0);
          }
        }
      }
    } catch (e) {
      // Если снимок недоступен — используем резервный расчёт
    }

    // 3. Чистый ввод средств за сегодня (TRANSFER)
    let netInflow = 0;
    try {
      const transfers = await signedGet("/fapi/v1/income", `startTime=${startOfDay}&incomeType=TRANSFER&limit=1000`);
      if (Array.isArray(transfers)) {
        for (const t of transfers) {
          netInflow += parseFloat(t.income || 0);
        }
      }
    } catch (e) {}

    // 4. Расчёт дневного PnL
    const currentWallet = parseFloat(account.totalWalletBalance || 0);
    let dailyPnl = 0;

    if (startWalletBalance !== null) {
      // Формула Binance: Ending Wallet Balance - Beginning Wallet Balance - Net Inflow
      dailyPnl = currentWallet - startWalletBalance - netInflow;
    } else {
      // Резервный вариант: сумма реализованного PnL, комиссий и фандинга за сегодня
      try {
        const income = await signedGet("/fapi/v1/income", `startTime=${startOfDay}&limit=1000`);
        let netIncome = 0;
        if (Array.isArray(income)) {
          for (const item of income) {
            if (item.incomeType === "TRANSFER") continue;
            netIncome += parseFloat(item.income || 0);
          }
        }
        dailyPnl = netIncome;
      } catch (e) {
        dailyPnl = 0;
      }
    }

    account.dailyPnl = dailyPnl;
    res.status(200).json(account);
  } catch (err) {
    res.status(500).json({ error: "Ошибка", message: err?.message || String(err) });
  }
}
