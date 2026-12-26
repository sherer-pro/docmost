import { createInstance } from "i18next";
import { expect, it } from "vitest";
import translation from "../../public/locales/ru-RU/translation.json";
import { formatMemberCount } from "./utils";

it("uses the Russian plural forms for a member list, including an empty one", async () => {
  const i18n = createInstance();
  await i18n.init({
    lng: "ru-RU",
    resources: { "ru-RU": { translation } },
  });
  expect([0, 1, 2, 5, 11, 21].map((n) => formatMemberCount(n, i18n.t))).toEqual([
    "0 участников",
    "1 участник",
    "2 участника",
    "5 участников",
    "11 участников",
    "21 участник",
  ]);
});
