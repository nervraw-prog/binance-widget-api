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

    // 1. Текущий аккаунт (walletBalance и позиции)
    const account = await signedGet("/fapi/v2/account");
    if (account && account.code && account.msg) {
      return res.status(account.code === -2015 ? 403 : 400).json(account);
    }

    // 2. Снимок аккаунта на начало дня (баланс кошелька)
    // endTime = начало дня + 1 мс, чтобы получить снимок за вчера/начало сегодня
    let startWalletBalance = null;
    try {
      const snapshot = await signedGetSapi("/sapi/v1/accountSnapshot", `type=FUTURES&limit=1&endTime=${startOfDay + 1}`);
      if (snapshot && snapshot.snapshotVos && snapshot.snapshotVos.length > 0) {
        const data = snapshot.snapshotVos[0].data;
        // В снимке FUTURES поле walletBalance может лежать в assets или напрямую
        if (data.assets && Array.isArray(data.assets)) {
          const usdtAsset = data.assets.find(a => a.asset === "USDT");
          if (usdtAsset) startWalletBalance = parseFloat(usdtAsset.walletBalance || usdtAsset.balance || 0);
        } else if (data.walletBalance !== undefined) {
          startWalletBalance = parseFloat(data.walletBalance);
        }
      }
    } catch (e) {
      // Если снимок недоступен — работаем без него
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

    // 4. Расчет дневного PnL по формуле Binance
    const currentWallet = parseFloat(account.totalWalletBalance || 0);
    let dailyPnl = 0;
    if (startWalletBalance !== null) {
      dailyPnl = currentWallet - startWalletBalance - netInflow;
    } else {
      // Fallback: если снимок недоступен, используем старую логику (менее точную)
      const income = await signedGet("/fapi/v1/income", `startTime=${startOfDay}&limit=1000`);
      let netIncome = 0;
      if (Array.isArray(income)) {
        for (const item of income) {
          if (item.incomeType === "TRANSFER") continue;
          netIncome += parseFloat(item.income || 0);
        }
      }
      dailyPnl = netIncome + parseFloat(account.totalUnrealizedProfit || 0);
    }

    account.dailyPnl = dailyPnl;
    res.status(200).json(account);
  } catch (err) {
    res.status(500).json({ error: "Ошибка", message: err?.message || String(err) });
  }
}
