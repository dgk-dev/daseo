import { WebSocket } from "ws";

/** Runs expressions in the main process of a test app started with `--inspect`. */
export async function connectMainProcess(inspectorPort) {
  const [target] = await (await fetch(`http://127.0.0.1:${inspectorPort}/json/list`)).json();
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  let id = 0;
  return {
    evaluate: (expression) =>
      new Promise((resolve, reject) => {
        id += 1;
        const wanted = id;
        const onMessage = (data) => {
          const message = JSON.parse(String(data));
          if (message.id !== wanted) return;
          socket.off("message", onMessage);
          if (message.result?.exceptionDetails) {
            reject(new Error(JSON.stringify(message.result.exceptionDetails)));
          } else resolve(message.result?.result?.value);
        };
        socket.on("message", onMessage);
        socket.send(
          JSON.stringify({
            id: wanted,
            method: "Runtime.evaluate",
            params: {
              expression,
              returnByValue: true,
              awaitPromise: true,
              includeCommandLineAPI: true,
            },
          }),
        );
      }),
    close: () => socket.close(),
  };
}
