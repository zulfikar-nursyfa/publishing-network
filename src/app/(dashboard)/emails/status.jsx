import { Badge } from "@/components/ui";

const tones = {
  draft: "gray",
  scheduled: "blue",
  sending: "blue",
  accepted: "green",
  failed: "red",
  cancelled: "gray",
};
export function CampaignStatus({ campaign }) {
  const retry = campaign.status === "scheduled" && !!campaign.last_error;
  return (
    <Badge dot tone={retry ? "amber" : tones[campaign.status]}>
      {retry ? "Retry pending" : campaign.status}
    </Badge>
  );
}
