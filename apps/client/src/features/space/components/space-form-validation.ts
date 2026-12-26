import type { TFunction } from "i18next";
import { isAxiosError } from "axios";
import { z } from "zod";
import { zodResolver } from "@/lib/zod-resolver";

export function isSpaceAddressTaken(error: unknown) {
  return (
    isAxiosError(error) &&
    error.response?.status === 400 &&
    error.response.data?.message ===
      "Space slug exists. Please use a unique space slug"
  );
}

export function spaceFormValidation(t: TFunction) {
  return zodResolver(
    z.object({
      name: z
        .string()
        .trim()
        .min(2, t("spaceAdmin.nameError"))
        .max(100, t("spaceAdmin.nameError")),
      slug: z
        .string()
        .regex(/^[a-zA-Z0-9]{2,100}$/, t("spaceAdmin.addressError")),
      description: z.string().max(500, t("spaceAdmin.descriptionError")),
    }),
  );
}
