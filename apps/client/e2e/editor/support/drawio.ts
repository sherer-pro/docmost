import type { Page } from "@playwright/test";

export async function mockDrawioEditor(page: Page) {
  await page.route(
    (url) =>
      url.searchParams.get("embed") === "1" &&
      url.searchParams.get("proto") === "json",
    (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `
          <button disabled>Save and Exit</button>
          <script>
            const button = document.querySelector("button");
            const send = (data) => parent.postMessage(JSON.stringify(data), "*");
            const model = "<mxfile><diagram><mxGraphModel><root/></mxGraphModel></diagram></mxfile>";
            const openingTag = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60" content="' +
              model.replaceAll("<", "&lt;").replaceAll(">", "&gt;") +
              '">';
            window.addEventListener("message", (event) => {
              if (event.source !== parent) return;
              const message = JSON.parse(event.data);
              if (message.action === "load") {
                button.disabled = false;
                send({ event: "load" });
              } else if (message.action === "export" && message.format === "xmlsvg") {
                const label = (button.dataset.label ?? "Diagram").replaceAll("&", "&amp;").replaceAll("<", "&lt;");
                const svg = openingTag + '<text x="8" y="40">' + label + '</text></svg>';
                send({ event: "export", data: svg, message });
              }
            });
            button.onclick = () => send({ event: "save", xml: model, exit: true });
            send({ event: "init" });
          </script>`,
      }),
  );
}

export async function saveMockDrawio(page: Page, label = "Diagram") {
  const save = page
    .frameLocator("iframe.diagrams-iframe")
    .getByRole("button", { name: "Save and Exit" });
  await save.evaluate((button, value) => (button.dataset.label = value), label);
  await save.click();
}
