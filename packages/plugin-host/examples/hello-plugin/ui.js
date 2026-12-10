// Pi Desktop 示例插件 · 面板 UI（契约 v1）
// 由 pi-web 在沙箱 iframe（sandbox="allow-scripts"）里加载，默认导出 mount(el, ctx)。
export default function mount(el, ctx) {
  const root = document.createElement("div");
  root.style.cssText = "display:flex;flex-direction:column;gap:12px;padding:16px;font:13px/1.5 var(--font-sans,sans-serif);color:var(--text,#ddd)";

  const heading = document.createElement("h2");
  heading.textContent = `Hello 插件 · ${ctx.pluginId}`;
  heading.style.cssText = "margin:0;font-size:15px;color:var(--accent,#7aa2f7)";

  const output = document.createElement("p");
  output.textContent = "点击按钮调用后端 greet。";
  output.style.margin = "0";

  const actions = document.createElement("div");
  actions.style.cssText = "display:flex;gap:8px";

  const greetButton = document.createElement("button");
  greetButton.textContent = "Greet";
  greetButton.style.cssText = "padding:6px 12px;border-radius:var(--radius,6px);border:1px solid var(--border,#444);background:var(--bg-elevated,#222);color:var(--text,#ddd);cursor:pointer";

  const echoButton = document.createElement("button");
  echoButton.textContent = "Echo";
  echoButton.style.cssText = greetButton.style.cssText;

  const status = document.createElement("p");
  status.textContent = "tick: -";
  status.style.cssText = "margin:0;color:var(--text-muted,#999)";

  greetButton.addEventListener("click", () => {
    ctx
      .invoke("greet", { name: "pi" })
      .then((result) => {
        output.textContent = result && typeof result.text === "string" ? result.text : JSON.stringify(result);
      })
      .catch((error) => {
        output.textContent = `invoke 失败：${error && error.message ? error.message : String(error)}`;
      });
  });

  echoButton.addEventListener("click", () => {
    const payload = { at: new Date().toISOString(), locale: ctx.locale };
    ctx
      .invoke("echo", payload)
      .then((result) => {
        output.textContent = `echo: ${JSON.stringify(result)}`;
      })
      .catch((error) => {
        output.textContent = `invoke 失败：${error && error.message ? error.message : String(error)}`;
      });
  });

  const offTick = ctx.on("tick", (data) => {
    status.textContent = `tick: ${data && typeof data.count === "number" ? data.count : "?"}`;
  });

  const offGreeted = ctx.on("greeted", (data) => {
    if (data && typeof data.text === "string") output.textContent = data.text;
  });

  actions.append(greetButton, echoButton);
  root.append(heading, output, actions, status);
  el.append(root);

  return {
    dispose() {
      offTick();
      offGreeted();
      root.remove();
    },
  };
}
