// In-process Node 24 regression checks only. No real credentials, child tools or external network.
const net=require("node:net"), cp=require("node:child_process"), dns=require("node:dns");
for(const k of Object.keys(process.env)) if (/(?:PROOFDECK_API_TOKEN|API_KEY|AUTH_TOKEN|OPENAI_|ANTHROPIC_|NXCORE_AI_)/i.test(k)) delete process.env[k];
const denied=()=>{throw Error("Offline test: external access disabled")};
global.fetch=denied;
net.Socket.prototype.connect=net.Server.prototype.listen=denied;
for (const m of [require("node:http"),require("node:https")])m.request=m.get=denied;
for (const m of [dns,dns.promises]) for(const f of ["lookup","resolve","resolve4","resolve6"])m[f]=denied;
for(const f of ["exec","execFile","spawn","fork","execSync","execFileSync","spawnSync"])cp[f]=denied;
require("node:module").syncBuiltinESMExports();
