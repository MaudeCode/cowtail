import { useQuery } from "@tanstack/react-query";
import { NavLink, Outlet, useLocation } from "react-router-dom";

import { hermesLevelTone, pipelineTone, type Tone } from "../../lib/itemPresentation";
import { healthQuery, hermesStatusQuery } from "../../lib/queries";
import { Badge, Icon, StatusDot } from "../ui";
import type { IconName } from "../ui/Icon";
import { MaintenanceButton } from "./Maintenance";

const links: [string, string, IconName][] = [
  ["/", "Inbox", "inbox"],
  ["/cluster", "Cluster", "server"],
  ["/history", "History", "history"],
  ["/hermes", "Hermes", "spark"],
  ["/settings", "Settings", "gear"],
];

function StatusChip({ label, tone }: { label: string; tone: Tone }) {
  return (
    <Badge className="max-[599px]:bg-transparent max-[599px]:px-0.5">
      <StatusDot tone={tone} />
      {/* Below 600 px the chips keep their dots; the labels stay for screen readers. */}
      <span className="max-[599px]:sr-only">{label}</span>
    </Badge>
  );
}

function ClusterChip() {
  const state = useQuery(healthQuery).data?.alertPipeline?.state;
  return <StatusChip label="Cluster" tone={state ? pipelineTone[state] : "muted"} />;
}

function HermesChip() {
  const level = useQuery(hermesStatusQuery).data?.status?.statusLevel;
  return <StatusChip label="Hermes" tone={level ? hermesLevelTone[level] : "muted"} />;
}

// Every signed-in page: the brand, the areas, and the cluster's and Hermes's state.
export default function Layout() {
  const { pathname } = useLocation();
  const mailbox = pathname === "/" || pathname.startsWith("/messages/");
  // Lists sit on the canvas; the message, item or incident being read sits on the lighter surface.
  const reading = /^\/(messages\/(?!batches\/)|items\/|incidents\/)/.test(pathname);
  return (
    <div className={`min-h-screen text-[0.8125rem] text-txt ${reading ? "bg-surface" : "bg-bg"}`}>
      <header className="flex items-center gap-[22px] border-b border-line px-[22px] py-3 max-[959px]:gap-4 max-[959px]:px-4">
        <span className="font-bold">Cowtail</span>
        <nav className="flex items-center gap-[22px] max-[959px]:gap-3.5">
          {links.map(([to, label, icon]) => (
            <NavLink
              key={to}
              to={to}
              end={to === "/"}
              className={({ isActive }) =>
                `flex items-center gap-1.5 ${isActive ? "font-semibold text-txt" : "text-gray-600 hover:text-txt"}`
              }
            >
              {({ isActive }) => (
                <>
                  <Icon name={icon} />
                  {/* Below 960 px only the current page keeps its label on screen. */}
                  <span className={isActive ? "" : "max-[959px]:sr-only"}>{label}</span>
                </>
              )}
            </NavLink>
          ))}
        </nav>
        {!mailbox && (
          <span className="ml-auto flex items-center gap-1.5">
            <ClusterChip />
            <HermesChip />
            <MaintenanceButton />
          </span>
        )}
      </header>
      <main className="px-[22px] pb-[22px] max-[959px]:px-4">
        <Outlet />
      </main>
    </div>
  );
}
