// 模拟 Electron `utilityProcess.fork()` 起的子进程，用来验证 worker 侧传输探测（C1）。
//
// 1. 注入假的 `process.parentPort`：`postMessage(msg)` 走保存下来的 IPC 发给测试进程，
//    `on("message", cb)` 保存监听器（Electron 语义：回调参数是 `{data}` 形状的 MessageEvent）。
// 2. 摘掉 `process.send` —— Electron utilityProcess 子进程本就**没有** process.send，
//    这样一旦 worker 又回退到 process.send，ready/invoke 往返立刻失败。
// 3. 宿主 → worker 的消息以 `{data: raw}` 形状投给 parentPort 监听器。
import process from "node:process";
import { pathToFileURL } from "node:url";

const workerUrl = process.argv[2];
const ipcSend = typeof process.send === "function" ? process.send.bind(process) : null;
if (!ipcSend) throw new Error("parent-port-bootstrap 需要 child_process.fork 的 IPC 通道");

const listeners = [];

process.parentPort = {
  postMessage(message) {
    ipcSend(message);
  },
  on(event, listener) {
    if (event === "message") listeners.push(listener);
    return process.parentPort;
  },
};

// 关键：模拟 Electron —— worker 只能靠 parentPort
process.send = undefined;

process.on("message", (message) => {
  for (const listener of listeners.slice()) listener({ data: message });
});

await import(pathToFileURL(workerUrl).href);
