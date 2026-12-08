import { ExternalLink } from "lucide-react";
import { linkUrl } from "@/lib/body-tools";
import { cn } from "@/components/ui";

export function WebsiteLink({ href, children, className }) {
  const url = linkUrl(href);
  if (!url) return children;

  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className={cn("underline underline-offset-2 hover:text-primary", className)}
    >
      {children}
      <ExternalLink aria-hidden="true" className="ml-1 inline size-3 align-[-0.125em]" />
    </a>
  );
}
