import { useElementSize } from "@mantine/hooks";
import classes from "./page-header.module.css";
import PageHeaderMenu from "@/features/page/components/header/page-header-menu.tsx";
import { Group } from "@mantine/core";
import Breadcrumb from "@/features/page/components/breadcrumbs/breadcrumb.tsx";

interface Props {
  readOnly?: boolean;
  canMoveDeleteShare?: boolean;
}
export default function PageHeader({ readOnly, canMoveDeleteShare }: Props) {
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
          <PageHeaderMenu
            compact={width > 0 && width < 640}
            readOnly={readOnly}
            canMoveDeleteShare={canMoveDeleteShare}
          />
        </Group>
      </Group>
    </div>
  );
}
