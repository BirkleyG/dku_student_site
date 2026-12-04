import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { getT } from "@/lib/i18n/server";
import { HandoffPhone } from "./HandoffPhone";

/** Phone side of "Add from your phone": opened by scanning the QR code on the computer. */
export default async function HandoffPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await auth();
  if (!session?.user) redirect(`/login?callbackUrl=${encodeURIComponent(`/wisdom/handoff/${id}`)}`);
  const t = await getT("wisdom");
  return (
    <div className="mx-auto max-w-md">
      <h1 className="font-display text-3xl">{t("fromPhone")}</h1>
      <p className="mt-2 text-sm text-ink/60">{t("handoffIntro")}</p>
      <div className="mt-6">
        <HandoffPhone id={id} />
      </div>
    </div>
  );
}
