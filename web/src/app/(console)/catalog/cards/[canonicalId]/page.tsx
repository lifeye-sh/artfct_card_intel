import { CardDetailWysiwygClient } from "@/components/CardDetailWysiwygClient";

export const dynamic = "force-dynamic";

export default async function CardDetailWorkbenchPage({
  params,
}: {
  params: Promise<{ canonicalId: string }>;
}) {
  const { canonicalId } = await params;
  return <CardDetailWysiwygClient canonicalId={decodeURIComponent(canonicalId)} />;
}
