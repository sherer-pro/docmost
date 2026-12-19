import { Group } from "@mantine/core";
import { useElementSize } from "@mantine/hooks";
import classes from "@/features/page/components/header/page-header.module.css";
import DatabaseHeaderMenu from "@/features/database/components/header/database-header-menu.tsx";
import Breadcrumb from "@/features/page/components/breadcrumbs/breadcrumb.tsx";

interface DatabaseHeaderProps {
  databaseId: string;
  databasePageId?: string;
  spaceSlug: string;
  readOnly?: boolean;
}

export default function DatabaseHeader({
  databaseId,
  databasePageId,
  spaceSlug,
  readOnly,
}: DatabaseHeaderProps) {
  const { ref, width } = useElementSize<HTMLDivElement>();
  return (
    <div ref={ref} className={classes.header}>
      <Group
        justify="space-between"
        h="100%"
        px="md"
        wrap="nowrap"
        className={classes.group}
      >
        <Breadcrumb />

        <Group
          justify="flex-end"
          h="100%"
          px="md"
          wrap="nowrap"
          gap="var(--mantine-spacing-xs)"
          className={classes.actions}
          data-testid="page-header-actions"
        >
          <DatabaseHeaderMenu
            databaseId={databaseId}
            databasePageId={databasePageId}
            spaceSlug={spaceSlug}
            compact={width > 0 && width < 640}
            readOnly={readOnly}
          />
        </Group>
      </Group>
    </div>
  );
}
