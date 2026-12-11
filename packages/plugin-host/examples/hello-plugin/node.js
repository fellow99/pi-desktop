// Pi Desktop 示例插件 · Node 后端（契约 v1）
// 两种运行模式（inprocess / isolated）逐字相同：宿主 API 是代理对象，差别只在传输层。
const TICK_INTERVAL_MS = 1000;

export default async function helloPlugin(host) {
  let greeting = "hello";
  let loud = false;
  let ticks = 0;

  async function readConfig() {
    const values = await host.config.get();
    if (typeof values.greeting === "string" && values.greeting !== "") greeting = values.greeting;
    loud = values.loud === true;
    return values;
  }

  function compose(name) {
    const text = `${greeting}, ${name}!`;
    return loud ? text.toUpperCase() : text;
  }

  // 面板 UI invoke("greet", { name }) → 这里
  host.events.on("ui:greet", (params) => {
    const name = params && typeof params.name === "string" ? params.name : "world";
    const text = compose(name);
    // 顺带演示「后端状态 → 面板实时刷新」
    host.events.emit("greeted", { text });
    return { text, greeting, loud };
  });

  // 回显：UI 发什么就回什么
  host.events.on("ui:echo", (params) => params);

  // 回显宿主内嵌 pi-web 基址（供需要 HTTP 直连内嵌 pi-web 的插件使用，如 sync-daemon 类插件）
  host.events.on("ui:piwebBase", () => ({ piwebBaseUrl: host.piwebBaseUrl }));

  // 配置回显（password 字段永不回显，宿主侧已隔离）
  host.events.on("ui:config", async () => readConfig());

  // 设置分区保存后宿主广播 config.changed
  host.events.on("config.changed", (values) => {
    if (values && typeof values === "object") {
      if (typeof values.greeting === "string" && values.greeting !== "") greeting = values.greeting;
      loud = values.loud === true;
    }
    host.log("info", "config.changed", { greeting, loud });
  });

  const timer = setInterval(() => {
    ticks += 1;
    host.events.emit("tick", { count: ticks, at: new Date().toISOString() });
  }, TICK_INTERVAL_MS);
  if (typeof timer.unref === "function") timer.unref();

  host.onShutdown(() => {
    clearInterval(timer);
    host.log("info", "hello-plugin shutdown");
  });

  await readConfig();
  host.log("info", "hello-plugin ready", {
    runtime: host.manifest.runtime,
    permissions: host.manifest.permissions,
  });
}
