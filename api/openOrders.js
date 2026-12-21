export default async function handler(req, res) {
  const API_KEY = process.env.API_KEY;
  const SECRET_KEY = process.env.SECRET_KEY;
  if (!API_KEY || !SECRET_KEY) return res.status(500).json({ error: "Keys not found" });

  const timestamp = Date.now();
  const query = `timestamp=${timestamp}&recvWindow=5000`;
  const encoder = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey("raw", encoder.encode(SECRET_KEY.trim()), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(query));
  const signatureHex = [...new Uint8Array(signature)].map(b => b.toString(16).padStart(2, "0")).join("");
  
  const url = `https://fapi.binance.com/fapi/v1/openOrders?${query}&signature=${signatureHex}`;
  const resp = await fetch(url, { headers: { "X-MBX-APIKEY": API_KEY.trim() } });
  const data = await resp.json();
  res.status(resp.status).json(data);
}
