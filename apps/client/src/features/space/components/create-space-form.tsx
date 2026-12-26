import {
  Alert,
  Group,
  Box,
  Button,
  TextInput,
  Stack,
  Textarea,
} from "@mantine/core";
import { useRef } from "react";
import { useForm } from "@mantine/form";
import slugify from "@sindresorhus/slugify";
import { useNavigate } from "react-router-dom";
import { useCreateSpaceMutation } from "@/features/space/queries/space-query.ts";
import { computeSpaceSlug } from "@/lib";
import { getSpaceUrl } from "@/lib/config.ts";
import { useTranslation } from "react-i18next";
import {
  isSpaceAddressTaken,
  spaceFormValidation,
} from "./space-form-validation";
import classes from "./settings/space-settings-page.module.css";

type FormValues = { name: string; slug: string; description: string };

export function CreateSpaceForm({
  administration = false,
}: {
  administration?: boolean;
}) {
  const { t } = useTranslation();
  const createSpaceMutation = useCreateSpaceMutation();
  const navigate = useNavigate();
  const addressEdited = useRef(false);

  const form = useForm<FormValues>({
    validate: spaceFormValidation(t),
    validateInputOnBlur: ["slug"],
    initialValues: {
      name: "",
      slug: "",
      description: "",
    },
  });

  const changeName = (name: string) => {
    form.setFieldValue("name", name);
    if (addressEdited.current) return;
    const initials = computeSpaceSlug(name.trim());
    const slug =
      initials.length >= 2 && !/\P{ASCII}/u.test(name)
        ? initials
        : slugify(name, { separator: "" });
    form.setFieldValue("slug", slug.slice(0, 100));
  };

  const handleSubmit = async (data: FormValues) => {
    if (createSpaceMutation.isPending) return;
    try {
      const createdSpace = await createSpaceMutation.mutateAsync({
        ...data,
        name: data.name.trim(),
      });
      navigate(
        administration
          ? `/settings/spaces/${createdSpace.slug}/general`
          : getSpaceUrl(createdSpace.slug),
      );
    } catch (error) {
      if (isSpaceAddressTaken(error)) {
        form.setFieldError("slug", t("spaceAdmin.addressTaken"));
      }
    }
  };

  return (
    <>
      <Box maw="500" mx="auto">
        <form
          className={classes.identityForm}
          onSubmit={form.onSubmit(handleSubmit)}
        >
          <Stack>
            <TextInput
              withAsterisk
              id="name"
              label={t("Space name")}
              placeholder={t("e.g Product Team")}
              variant="filled"
              disabled={createSpaceMutation.isPending}
              {...form.getInputProps("name")}
              onChange={(event) => changeName(event.currentTarget.value)}
            />

            <TextInput
              withAsterisk
              id="slug"
              label={t("spaceAdmin.spaceAddress")}
              description={t("spaceAdmin.addressRule")}
              placeholder="editorial"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              variant="filled"
              disabled={createSpaceMutation.isPending}
              {...form.getInputProps("slug")}
              onChange={(event) => {
                addressEdited.current = true;
                form.setFieldValue("slug", event.currentTarget.value);
              }}
            />

            <Textarea
              id="description"
              label={t("Space description")}
              placeholder={t("e.g Space for product team")}
              variant="filled"
              autosize
              minRows={2}
              maxRows={8}
              disabled={createSpaceMutation.isPending}
              {...form.getInputProps("description")}
            />
          </Stack>

          {createSpaceMutation.isError &&
            !isSpaceAddressTaken(createSpaceMutation.error) && (
              <Alert mt="md" color="red" role="alert">
                {t("spaceAdmin.saveFailed")}
              </Alert>
            )}
          <Group justify="flex-end" mt="md">
            <Button type="submit" loading={createSpaceMutation.isPending}>
              {t("Create")}
            </Button>
          </Group>
        </form>
      </Box>
    </>
  );
}
