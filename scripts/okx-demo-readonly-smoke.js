import { createOkxDemoReadOnlyAccountClient } from "../src/okx-demo-readonly-account-client.js";

const credentials = {
  mode: "demo",
  apiKey: process.env.OKX_DEMO_API_KEY,
  secretKey: process.env.OKX_DEMO_SECRET_KEY,
  passphrase: process.env.OKX_DEMO_PASSPHRASE,
};

function safeFail() {
  console.error("OKX_DEMO_READONLY_CHECK_FAILED");
  process.exitCode = 1;
}

try {
  const client = createOkxDemoReadOnlyAccountClient(credentials);
  const [balance, positions, config] = await Promise.all([
    client.getBalance(),
    client.getPositions(),
    client.getAccountConfig(),
  ]);

  for (const result of [balance, positions, config]) {
    if (result?.source !== "OKX_DEMO_PRIVATE_REST" ||
        result?.mode !== "demo" || result?.readOnly !== true ||
        !Array.isArray(result?.data)) {
      throw new Error("UNTRUSTED_RESPONSE");
    }
  }

  const account = config.data[0];
  if (!account || typeof account.posMode !== "string") {
    throw new Error("ACCOUNT_CONFIG_INVALID");
  }

  const balanceDetails = balance.data[0]?.details;
  if (!Array.isArray(balanceDetails)) {
    throw new Error("BALANCE_INVALID");
  }

  console.log(JSON.stringify({
    status: "connected_read_only",
    mode: "demo",
    readOnly: true,
    futuresPositionMode: account.posMode,
    balanceCurrencyCount: balanceDetails.length,
    openPositionCount: positions.data.filter(row => Number(row?.pos) !== 0).length,
    checkedEndpoints: ["account/balance", "account/positions", "account/config"],
  }));
} catch {
  safeFail();
}
