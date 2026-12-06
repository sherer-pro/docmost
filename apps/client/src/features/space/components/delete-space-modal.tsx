import { Button, Divider, Group, Modal, Text, TextInput } from "@mantine/core";
import { useDisclosure } from "@mantine/hooks";
import {
  useDeleteSpaceMutation,
  useSpaceTrashActionMutation,
} from "../queries/space-query";
import { useField } from "@mantine/form";
import { ISpace } from "../types/space.types";
import { useNavigate } from "react-router-dom";
import APP_ROUTE from "@/lib/app-route";
import { Trans, useTranslation } from "react-i18next";
import { useState } from "react";

interface DeleteSpaceModalProps {
  space: Pick<ISpace, "id" | "slug" | "name">;
  returnTo?: string;
  deletedAt?: string;
}

export default function DeleteSpaceModal({
  space,
  returnTo,
  deletedAt,
}: DeleteSpaceModalProps) {
  const { t } = useTranslation();
  const [opened, { open, close }] = useDisclosure(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const deleteSpaceMutation = useDeleteSpaceMutation();
  const purge = useSpaceTrashActionMutation("purge");
  const navigate = useNavigate();
  const closeModal = () => {
    confirmNameField.reset();
    close();
  };

  const confirmNameField = useField({
    initialValue: "",
    validateOnChange: true,
    validate: (value) =>
      value.trim().toLowerCase() === space.name.trim().toLocaleLowerCase()
        ? null
        : t("Names do not match"),
  });

  const handleDelete = async () => {
    if (
      confirmNameField.getValue().trim().toLowerCase() !==
      space.name.trim().toLowerCase()
    ) {
      confirmNameField.validate();
      return;
    }

    setIsDeleting(true);
    try {
      if (deletedAt) {
        await purge.mutateAsync({ id: space.id, deletedAt });
        closeModal();
      } else {
        await deleteSpaceMutation.mutateAsync({
          id: space.id,
          slug: space.slug,
        });
        navigate(returnTo ?? APP_ROUTE.HOME);
      }
    } catch {
      // The mutation displays the error and keeps the confirmation open.
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <>
      <Button
        onClick={open}
        variant="light"
        color="red"
        c="var(--mantine-color-text)"
      >
        {t(deletedAt ? "spaceAdmin.trash.purge" : "spaceAdmin.trash.move")}
      </Button>

      <Modal
        opened={opened}
        onClose={closeModal}
        title={t(
          deletedAt
            ? "spaceAdmin.trash.purgeTitle"
            : "spaceAdmin.trash.moveTitle",
        )}
        closeButtonProps={{ "aria-label": t("Close") }}
      >
        <Divider size="xs" mb="xs" />
        <Text>
          {t(
            deletedAt
              ? "All pages, comments, attachments and permissions in this space will be deleted irreversibly."
              : "spaceAdmin.trash.retention",
          )}
        </Text>
        <Text mt="sm">
          <Trans
            defaults="Type the space name <b>{{spaceName}}</b> to confirm your action."
            values={{ spaceName: space.name }}
            components={{ b: <Text span fw={500} /> }}
          />
        </Text>
        <TextInput
          {...confirmNameField.getInputProps()}
          variant="filled"
          placeholder={t("Confirm space name")}
          aria-label={t("Confirm space name")}
          py="sm"
          data-autofocus
        />
        <Group justify="flex-end" mt="md">
          <Button onClick={closeModal} variant="default">
            {t("Cancel")}
          </Button>
          <Button onClick={handleDelete} color="red.8" loading={isDeleting}>
            {t("Confirm")}
          </Button>
        </Group>
      </Modal>
    </>
  );
}
