import { CardSkeleton, PageHeader } from "@/components/ui";

export default function Loading() {
  return (
    <>
      <PageHeader title="Pipeline health" />
      <CardSkeleton className="h-28" />
      <div className="grid gap-4 lg:grid-cols-2">
        <CardSkeleton />
        <CardSkeleton />
      </div>
    </>
  );
}
