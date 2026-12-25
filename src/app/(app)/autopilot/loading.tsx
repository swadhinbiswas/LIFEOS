import { FormSkeleton, PageHeaderSkeleton, PanelSkeleton } from "@/components/tui/skeleton";

/** The autopilot control room: header + stacked panels with lists/forms. */
export default function Loading() {
  return (
    <div className="grid gap-4" data-slot="loading-autopilot">
      <PageHeaderSkeleton title="w-28" control="w-20" />
      <div className="grid gap-4 md:grid-cols-2">
        <PanelSkeleton label="w-24" rows={2} />
        <PanelSkeleton label="w-24" rows={3} />
      </div>
      <PanelSkeleton label="w-32" rows={4} />
      <div className="grid gap-4 lg:grid-cols-2">
        <PanelSkeleton label="w-28" rows={5} />
        <PanelSkeleton label="w-20" rows={3} />
      </div>
      <PanelSkeleton label="w-28" rows={3}>
        <FormSkeleton fields={4} />
      </PanelSkeleton>
    </div>
  );
}
