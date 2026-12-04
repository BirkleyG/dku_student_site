import { redirect } from "next/navigation";
import { formatCampus } from "@/lib/datetime";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isAnyAdmin, hasScope, canModerateEvent } from "@/lib/permissions";
import { EVENT_CATEGORY_MAP } from "@/lib/event-categories";
import { Reveal } from "@/components/motion/Reveal";
import { DeleteButton } from "@/components/shell/DeleteButton";
import { TabsShell } from "./TabsShell";
import { UsersPanel } from "./UsersPanel";
import { InviteCodesPanel } from "./InviteCodesPanel";
import { ChatGroupsPanel } from "./ChatGroupsPanel";
import { getT } from "@/lib/i18n/server";

export default async function AdminPage() {
  const session = await auth();
  if (!session?.user?.email) redirect("/login");

  const t = await getT("admin");

  const requester = await prisma.user.findUnique({ where: { email: session.user.email } });
  if (!requester || !isAnyAdmin(requester)) redirect("/home");

  const isSuperAdmin = requester.role === "ADMIN";

  const [events, clubs, wisdomPlaces, dearDkuPosts, chatGroups, users, inviteCodes] = await Promise.all([
    hasScope(requester, "EVENTS") || hasScope(requester, "SPORTS")
      ? prisma.event.findMany({
          orderBy: { startsAt: "desc" },
          take: 20,
          include: { host: { select: { firstName: true, lastName: true } } },
        })
      : Promise.resolve([]),
    hasScope(requester, "CLUBS")
      ? prisma.club.findMany({ orderBy: { createdAt: "desc" }, take: 20 })
      : Promise.resolve([]),
    hasScope(requester, "WISDOM")
      ? prisma.place.findMany({
          orderBy: { createdAt: "desc" },
          take: 50,
          include: { category: { select: { name: true } }, _count: { select: { notes: true } } },
        })
      : Promise.resolve([]),
    hasScope(requester, "DEARDKU")
      ? prisma.dearDkuPost.findMany({
          orderBy: { createdAt: "desc" },
          take: 20,
          include: { _count: { select: { comments: true } } },
        })
      : Promise.resolve([]),
    hasScope(requester, "CHAT")
      ? prisma.chatChannel.findMany({
          where: { kind: "GROUP" },
          orderBy: { createdAt: "desc" },
          include: { _count: { select: { members: true } } },
        })
      : Promise.resolve([]),
    isSuperAdmin
      ? prisma.user.findMany({
          orderBy: { createdAt: "desc" },
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            netId: true,
            role: true,
            adminScopes: true,
            emailVerified: true,
          },
        })
      : Promise.resolve([]),
    isSuperAdmin
      ? prisma.inviteCode.findMany({
          orderBy: { createdAt: "desc" },
          include: { usedBy: { select: { firstName: true, lastName: true, email: true } } },
        })
      : Promise.resolve([]),
  ]);

  const tabs = [];

  if (isSuperAdmin) {
    tabs.push({
      key: "permissions",
      label: t("permissionsTab"),
      content: (
        <UsersPanel
          currentUserId={requester.id}
          initialUsers={users.map((u) => ({ ...u, emailVerified: u.emailVerified?.toISOString() ?? null }))}
        />
      ),
    });
    tabs.push({
      key: "invites",
      label: t("invitesTab"),
      content: (
        <InviteCodesPanel
          initialCodes={inviteCodes.map((c) => ({
            ...c,
            usedAt: c.usedAt?.toISOString() ?? null,
            createdAt: c.createdAt.toISOString(),
          }))}
        />
      ),
    });
  }

  if (events.length || hasScope(requester, "EVENTS") || hasScope(requester, "SPORTS")) {
    tabs.push({
      key: "events",
      label: t("eventsTab"),
      content: (
        <ModerationList
          empty={t("noEvents")}
          rows={events
            .filter((e) => canModerateEvent(requester, e.category))
            .map((e) => ({
              id: e.id,
              title: e.title,
              subtitle: `${EVENT_CATEGORY_MAP[e.category].label} · ${formatCampus(e.startsAt, e.allDay ? "MMM d" : "MMM d, h:mm a")}${e.allDay ? " (all day)" : ""} · ${e.host.firstName} ${e.host.lastName}`,
              endpoint: `/api/events/${e.id}`,
            }))}
        />
      ),
    });
  }

  if (hasScope(requester, "CLUBS")) {
    tabs.push({
      key: "clubs",
      label: t("clubsTab"),
      content: (
        <ModerationList
          empty={t("noClubs")}
          rows={clubs.map((c) => ({ id: c.id, title: c.name, subtitle: c.category, endpoint: `/api/clubs/${c.id}` }))}
        />
      ),
    });
  }

  if (hasScope(requester, "WISDOM")) {
    tabs.push({
      key: "wisdom",
      label: t("wisdomTab"),
      content: (
        <ModerationList
          empty={t("noWisdom")}
          rows={wisdomPlaces.map((w) => ({
            id: w.id,
            title: w.name,
            subtitle: `${w.category.name} · ${t("recCount", { n: w._count.notes, s: w._count.notes === 1 ? "" : "s" })}`,
            endpoint: `/api/places/${w.id}`,
          }))}
        />
      ),
    });
  }

  if (hasScope(requester, "DEARDKU")) {
    tabs.push({
      key: "dearDku",
      label: t("dearDkuTab"),
      content: (
        <ModerationList
          empty={t("noDearDku")}
          rows={dearDkuPosts.map((p) => ({
            id: p.id,
            title: p.title,
            subtitle: `${p.category} · ${t("feedbackCount", { n: p._count.comments, s: p._count.comments === 1 ? "" : "s" })}`,
            endpoint: `/api/dear-dku/${p.id}`,
          }))}
        />
      ),
    });
  }

  if (hasScope(requester, "CHAT")) {
    tabs.push({
      key: "chat",
      label: t("chatGroupsTab"),
      content: (
        <ChatGroupsPanel
          initialGroups={chatGroups.map((g) => ({
            id: g.id,
            name: g.name,
            description: g.description,
            inviteCode: g.inviteCode,
            memberCount: g._count.members,
            createdAt: g.createdAt.toISOString(),
          }))}
        />
      ),
    });
  }

  return (
    <div>
      <Reveal>
        <h1 className="font-display text-4xl">
          {isSuperAdmin ? t("pageTitleSuperAdmin") : t("pageTitleModerator")}
        </h1>
      </Reveal>

      <Reveal delay={0.1} className="mt-10">
        <TabsShell tabs={tabs} />
      </Reveal>
    </div>
  );
}

function ModerationList({
  rows,
  empty,
}: {
  rows: { id: string; title: string; subtitle: string; endpoint: string }[];
  empty: string;
}) {
  if (rows.length === 0) {
    return <p className="text-sm text-ink/40">{empty}</p>;
  }

  return (
    <div className="space-y-2">
      {rows.map((row) => (
        <div key={row.id} className="flex items-center justify-between gap-3 rounded-2xl border border-ink/10 bg-paper px-4 py-3">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-ink">{row.title}</p>
            <p className="truncate text-xs text-ink/45">{row.subtitle}</p>
          </div>
          <DeleteButton endpoint={row.endpoint} redirectTo="/admin" />
        </div>
      ))}
    </div>
  );
}
