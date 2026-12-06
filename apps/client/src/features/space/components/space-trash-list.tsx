import { Badge, Button, Group, Modal, Table, Text } from "@mantine/core";
import type { SpaceAdministrationItem } from "@docmost/api-contract";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AuthenticationStepUp } from "@/features/security/components/authentication-step-up";
import tableClasses from "@/components/ui/responsive-table.module.css";
import {
  getResponsiveDetailsCellProps,
  getResponsiveMetaCellProps,
} from "@/components/ui/responsive-table";
import { useSpaceTrashActionMutation } from "../queries/space-query";
import DeleteSpaceModal from "./delete-space-modal";

export default function SpaceTrashList({
  items,
}: {
  items: SpaceAdministrationItem[];
}) {
  const { t, i18n } = useTranslation();
  const [verificationId, setVerificationId] = useState<string>();
  const verification = items.find(
    (item) => item.id === verificationId && item.requiresStepUp,
  );
  const dateTime = new Intl.DateTimeFormat(i18n.resolvedLanguage, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const restore = useSpaceTrashActionMutation("restore");

  return (
    <>
      <Table.ScrollContainer
        minWidth={620}
        className={tableClasses.responsiveScroll}
      >
        <Table className={tableClasses.responsiveTable} verticalSpacing="md">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{t("Space")}</Table.Th>
              <Table.Th>{t("spaceAdmin.trash.purgeAt")}</Table.Th>
              <Table.Th>{t("spaceAdmin.actions")}</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {items.map((space) => {
              const { id, deletedAt, purgeAt } = space;
              if (!deletedAt || !purgeAt) return null;
              const expired = Date.parse(purgeAt) <= Date.now();
              return (
                <Table.Tr key={id}>
                  <Table.Td {...getResponsiveDetailsCellProps(t("Space"))}>
                    <Group gap="xs">
                      <Text fw={600} style={{ overflowWrap: "anywhere" }}>
                        {space.name}
                      </Text>
                      {space.archivedAt && (
                        <Badge variant="light" color="gray">
                          {t("Archived")}
                        </Badge>
                      )}
                    </Group>
                    <Text size="xs" c="dimmed" style={{ overflowWrap: "anywhere" }}>
                      /s/{space.slug}
                    </Text>
                  </Table.Td>
                  <Table.Td
                    {...getResponsiveMetaCellProps(
                      t("spaceAdmin.trash.purgeAt"),
                    )}
                  >
                    <Text size="sm" component="time" dateTime={purgeAt}>
                      {dateTime.format(new Date(purgeAt))}
                    </Text>
                  </Table.Td>
                  <Table.Td {...getResponsiveDetailsCellProps()}>
                    {space.canManage ? (
                      <Group gap="xs" justify="flex-end">
                        <Button
                          variant="light"
                          disabled={
                            expired ||
                            (restore.isPending && restore.variables.id !== id)
                          }
                          loading={
                            restore.isPending && restore.variables.id === id
                          }
                          onClick={() => restore.mutate({ id, deletedAt })}
                        >
                          {t("Restore")}
                        </Button>
                        <DeleteSpaceModal space={space} deletedAt={deletedAt} />
                      </Group>
                    ) : space.requiresStepUp ? (
                      <Group justify="flex-end">
                        <Button
                          variant="light"
                          onClick={() => setVerificationId(id)}
                        >
                          {t("spaceAdmin.confirmSignIn")}
                        </Button>
                      </Group>
                    ) : null}
                  </Table.Td>
                </Table.Tr>
              );
            })}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      {verification && (
        <Modal
          opened
          title={verification.name}
          onClose={() => setVerificationId(undefined)}
          size="lg"
        >
          <AuthenticationStepUp
            requirements={verification.missingRequirements ?? []}
          />
        </Modal>
      )}
    </>
  );
}
