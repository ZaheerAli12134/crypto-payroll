import express from "express";
import cors from "cors";
import "dotenv/config";

import { privateKeyToAccount } from "viem/accounts";
import { createPublicClient, createWalletClient, http, defineChain, pad, maxUint256 } from "viem";
import { randomBytes } from "crypto";

const arcTestnet = defineChain({
  id: 5042002,
  name: "Arc Testnet",
  nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
  rpcUrls: {
    default: { http: [process.env.RPC_ARC] }
  },
  blockExplorers: {
    default: {
      name: "Arc Explorer",
      url: "https://testnet.arcscan.app"
    }
  }
});

const ARC_DOMAIN = 26;
const ARC_USDC = "0x3600000000000000000000000000000000000000";
const GATEWAY_WALLET = "0x0077777d7EBA4688BDeF3E311b846F25870A19B9";
const GATEWAY_MINTER = "0x0022222ABE238Cc2C7Bb1f21003F0a260052475B";

const backendAccount = privateKeyToAccount(process.env.PRIVATE_KEY);

const walletClient = createWalletClient({
  chain: arcTestnet,
  transport: http(),
  account: backendAccount
});

const publicClient = createPublicClient({
  chain: arcTestnet,
  transport: http()
});

function addressToBytes32(address) {
  return pad(address.toLowerCase(), { size: 32 });
}

function createBurnIntent({ from, to, account, amount }) {
  return {
    maxBlockHeight: maxUint256,
    maxFee: 2_010000n,
    spec: {
      version: 1,
      sourceDomain: from,
      destinationDomain: to,
      sourceContract: GATEWAY_WALLET,
      destinationContract: GATEWAY_MINTER,
      sourceToken: ARC_USDC,
      destinationToken: ARC_USDC,
      sourceDepositor: account,
      destinationRecipient: account,
      sourceSigner: backendAccount.address,
      destinationCaller: "0x0000000000000000000000000000000000000000",
      value: BigInt(amount * 1e6),
      salt: "0x" + randomBytes(32).toString("hex"),
      hookData: "0x"
    }
  };
}

function burnIntentTypedData(intent) {
  return {
    domain: { name: "GatewayWallet", version: "1" },
    primaryType: "BurnIntent",
    types: {
      EIP712Domain: [
        { name: "name", type: "string" },
        { name: "version", type: "string" }
      ],
      TransferSpec: [
        { name: "version", type: "uint32" },
        { name: "sourceDomain", type: "uint32" },
        { name: "destinationDomain", type: "uint32" },
        { name: "sourceContract", type: "bytes32" },
        { name: "destinationContract", type: "bytes32" },
        { name: "sourceToken", type: "bytes32" },
        { name: "destinationToken", type: "bytes32" },
        { name: "sourceDepositor", type: "bytes32" },
        { name: "destinationRecipient", type: "bytes32" },
        { name: "sourceSigner", type: "bytes32" },
        { name: "destinationCaller", type: "bytes32" },
        { name: "value", type: "uint256" },
        { name: "salt", type: "bytes32" },
        { name: "hookData", type: "bytes" }
      ],
      BurnIntent: [
        { name: "maxBlockHeight", type: "uint256" },
        { name: "maxFee", type: "uint256" },
        { name: "spec", type: "TransferSpec" }
      ]
    },
    message: {
      ...intent,
      spec: {
        ...intent.spec,
        sourceContract: addressToBytes32(intent.spec.sourceContract),
        destinationContract: addressToBytes32(intent.spec.destinationContract),
        sourceToken: addressToBytes32(intent.spec.sourceToken),
        destinationToken: addressToBytes32(intent.spec.destinationToken),
        sourceDepositor: addressToBytes32(intent.spec.sourceDepositor),
        destinationRecipient: addressToBytes32(intent.spec.destinationRecipient),
        sourceSigner: addressToBytes32(intent.spec.sourceSigner),
        destinationCaller: addressToBytes32(intent.spec.destinationCaller)
      }
    }
  };
}

const app = express();
app.use(cors());
app.use(express.json());

console.log("Backend signer:", backendAccount.address);

app.post("/deposit", async (req, res) => {
  try {
    const { fromAddress, amount } = req.body;
    const atomic = BigInt(amount * 1e6);

    const depositTx = await walletClient.writeContract({
      address: GATEWAY_WALLET,
      abi: [
        {
          name: "deposit",
          type: "function",
          stateMutability: "nonpayable",
          inputs: [
            { type: "address", name: "token" },
            { type: "uint256", name: "value" }
          ]
        }
      ],
      functionName: "deposit",
      args: [ARC_USDC, atomic],
      account: fromAddress
    });

    res.json({ success: true, tx: depositTx });
  } catch (e) {
    console.error(e);
    res.status(400).json({ success: false, error: e.message });
  }
});

app.get("/balance", async (req, res) => {
  try {
    const user = req.query.address;

    const response = await fetch(
      "https://gateway-api-testnet.circle.com/v1/balances",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: "USDC",
          sources: [{ depositor: user, domain: ARC_DOMAIN }]
        })
      }
    );

    const data = await response.json();
    res.json(data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post("/withdraw", async (req, res) => {
  try {
    const { recipient, amount } = req.body;

    const intent = createBurnIntent({
      from: ARC_DOMAIN,
      to: ARC_DOMAIN,
      account: recipient,
      amount
    });

    const typedData = burnIntentTypedData(intent);
    const signature = await backendAccount.signTypedData(typedData);

    const payload = [
      {
        burnIntent: typedData.message,
        signature
      }
    ];

    const resp = await fetch(
      "https://gateway-api-testnet.circle.com/v1/transfer",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload, (_, v) =>
          typeof v === "bigint" ? v.toString() : v
        )
      }
    );

    const data = await resp.json();
    res.json({ success: true, data });
  } catch (e) {
    console.error(e);
    res.status(400).json({ success: false, error: e.message });
  }
});

app.listen(3000, () => console.log("API running on :3000"));
