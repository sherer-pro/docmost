import SpaceHomeTabs from "@/features/space/components/space-home-tabs.tsx";
import { Navigate, useParams, useSearchParams } from "react-router-dom";
import { useGetSpaceBySlugQuery } from "@/features/space/queries/space-query.ts";
import { getAppName } from "@/lib/config.ts";
import { Helmet } from "react-helmet-async";
import { Loader } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { PageFrame, SectionHeader } from "@/components/ui/page-frame";
import { useSpaceHome } from "@/features/space/queries/space-home-query";
import { buildPageUrl } from "@/features/page/page.utils";

export default function SpaceHome() {
  const { t } = useTranslation();
  const { spaceSlug } = useParams();
  const { data: space } = useGetSpaceBySlugQuery(spaceSlug);
  const [params] = useSearchParams();
  const showOverview = params.get("view") === "overview";
  const resolveHome = !!space && !showOverview && !space.archivedAt;
  const home = useSpaceHome(resolveHome ? space.id : undefined);

  if (resolveHome && home.isSuccess && !home.isFetching && home.data.page) {
    const { slugId, title } = home.data.page;
    return (
      <Navigate
        to={buildPageUrl(space.slug, slugId, title ?? undefined)}
        replace
      />
    );
  }

  return (
    <>
      <Helmet>
        <title>
          {space?.name || t("Overview")} - {getAppName()}
        </title>
      </Helmet>
      <PageFrame size="document">
        <SectionHeader title={space?.name || t("Overview")} />
        {space &&
          (resolveHome && home.isPending ? (
            <Loader size="sm" aria-label={t("page.access.state.loading")} />
          ) : (
            <SpaceHomeTabs />
          ))}
      </PageFrame>
    </>
  );
}
