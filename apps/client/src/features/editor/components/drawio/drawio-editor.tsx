import { useEffect, useRef } from "react";
import { getDrawioUrl } from "@/lib/config";
import { DrawioSource, inferDrawioBorder } from "./drawio-file";

type DrawioEditorProps = {
  source: DrawioSource;
  dark: boolean;
  onSave: (data: string, border: number) => Promise<void>;
  onClose: () => void;
};

export function DrawioEditor({
  source,
  dark,
  onSave,
  onClose,
}: DrawioEditorProps) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const handlers = useRef({ onSave, onClose });
  useEffect(() => {
    handlers.current = { onSave, onClose };
  }, [onSave, onClose]);

  const url = new URL(getDrawioUrl());
  url.search = new URLSearchParams({
    embed: "1",
    proto: "json",
    ui: dark ? "dark" : "kennedy",
    spin: "1",
    libraries: "1",
    saveAndExit: "1",
    noSaveBtn: "1",
  }).toString();
  const { origin, href } = url;

  useEffect(() => {
    let border = source.border;
    let previewTimer: number | undefined;
    let saveRequested = false;
    let uploading = false;
    let saveId = 0;

    const send = (message: Record<string, unknown>) => {
      iframe.current?.contentWindow?.postMessage(
        JSON.stringify(message),
        origin,
      );
    };
    const exportForSave = () => {
      send({
        action: "export",
        format: "xmlsvg",
        border,
        docmostSaveId: ++saveId,
      });
    };
    const finishMeasuring = (measuredBorder: number) => {
      window.clearTimeout(previewTimer);
      border = measuredBorder;
      if (saveRequested) exportForSave();
    };

    const receive = (event: MessageEvent) => {
      if (
        event.origin !== origin ||
        event.source !== iframe.current?.contentWindow ||
        typeof event.data !== "string"
      )
        return;

      let data;
      try {
        data = JSON.parse(event.data);
      } catch {
        return;
      }

      switch (data?.event) {
        case "init":
          send({ action: "load", xml: source.xml });
          break;
        case "load":
          if (border === undefined && previewTimer === undefined) {
            previewTimer = window.setTimeout(() => finishMeasuring(0), 10_000);
            send({
              action: "export",
              format: "xmlsvg",
              border: 0,
              embedImages: false,
              embedFonts: false,
              docmostMeasure: true,
            });
          }
          break;
        case "save":
          if (!uploading) {
            saveRequested = true;
            if (border !== undefined) exportForSave();
          }
          break;
        case "export":
          if (border === undefined && data.message?.docmostMeasure) {
            let measuredBorder = 0;
            try {
              measuredBorder = inferDrawioBorder(
                source.previewSize!,
                data.data,
              );
            } catch {
              // Older editors can omit a preview for an empty graph.
            }
            finishMeasuring(measuredBorder);
          } else if (saveRequested && data.message?.docmostSaveId === saveId) {
            saveRequested = false;
            uploading = true;
            void handlers.current.onSave(data.data, border ?? 0).finally(() => {
              uploading = false;
            });
          }
          break;
        case "exit":
          if (!saveRequested && !uploading) handlers.current.onClose();
          break;
      }
    };

    window.addEventListener("message", receive);
    return () => {
      window.clearTimeout(previewTimer);
      window.removeEventListener("message", receive);
    };
  }, [href, origin, source]);

  return (
    <iframe
      ref={iframe}
      src={href}
      className="diagrams-iframe"
      title="Diagrams.net"
      allow="clipboard-read; clipboard-write"
      style={{ width: "100%", height: "100%", border: 0 }}
    />
  );
}
