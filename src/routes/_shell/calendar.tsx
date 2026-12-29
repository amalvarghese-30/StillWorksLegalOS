import { createFileRoute } from "@tanstack/react-router";
import { useState, useMemo, useEffect } from "react";
import { Plus, CalendarDays, ChevronLeft, ChevronRight, Gavel, PhoneCall, CheckSquare, Users, Building2, User, Loader2, AlertTriangle, Search, Pencil } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/auth";
import { useCalendarEvents, type CalendarEvent } from "@/services/calendar";
import { useEmployees } from "@/services/admin";
import { ScheduleHearingDialog } from "@/components/calendar/ScheduleHearingDialog";
import { DayDetailsDialog } from "@/components/calendar/DayDetailsDialog";
import { ErrorState } from "@/components/common/ErrorState";
import { StaleDataBanner } from "@/components/common/StaleDataBanner";

export function getLocalDateKey(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "";
  }

  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");

  return `${year}-${month}-${day}`;
}

export const Route = createFileRoute("/_shell/calendar")({
  head: () => ({
    meta: [
      { title: "Calendar · SS Associates Legal-Tech LLP" },
      {
        name: "description",
        content: "Hearings, tasks, call reminders and firm events across month, week, day and agenda views.",
      },
      { property: "og:title", content: "Calendar · SS Associates Legal-Tech LLP" },
      {
        property: "og:description",
        content: "Hearings, tasks, call reminders and firm events in one schedule.",
      },
    ],
  }),
  validateSearch: (search: Record<string, unknown>): { date?: string; filter?: string } => ({
    ...(typeof search["date"] === "string" ? { date: search["date"] } : {}),
    ...(typeof search["filter"] === "string" ? { filter: search["filter"] } : {}),
  }),
  component: CalendarPage,
});

const LEGEND = [
  { label: "Hearings", cls: "bg-primary", icon: Gavel },
  { label: "Call reminders", cls: "bg-warning", icon: PhoneCall },
  { label: "Tasks due", cls: "bg-violet", icon: CheckSquare },
  { label: "Leave", cls: "bg-success", icon: User },
  { label: "Firm events", cls: "bg-indigo", icon: Building2 },
  { label: "Personal", cls: "bg-muted-foreground/30", icon: CalendarDays },
] as const;

function getEventCls(type: string): string {
  const map: Record<string, string> = {
    hearing: "bg-primary/12 text-primary border-l-2 border-primary",
    task: "bg-violet/18 text-indigo border-l-2 border-violet",
    call_reminder: "bg-warning/15 text-warning border-l-2 border-warning",
    leave: "bg-success/12 text-success border-l-2 border-success",
    firm_event: "bg-indigo/15 text-indigo border-l-2 border-indigo",
    personal: "bg-muted/30 text-muted-foreground border-l-2 border-muted-foreground/50",
  };
  return map[type] ?? "bg-muted/20 text-muted-foreground border-l-2 border-muted-foreground/40";
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function CalendarPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const routeSearch = Route.useSearch();
  const today = new Date();
  const [currentYear, setCurrentYear] = useState(() => {
    if (routeSearch.date) {
      const parsed = new Date(routeSearch.date);
      if (!Number.isNaN(parsed.getTime())) return parsed.getFullYear();
    }
    return today.getFullYear();
  });
  const [currentMonth, setCurrentMonth] = useState(() => {
    if (routeSearch.date) {
      const parsed = new Date(routeSearch.date);
      if (!Number.isNaN(parsed.getTime())) return parsed.getMonth();
    }
    return today.getMonth();
  });
  const [view, setView] = useState(() =>
    typeof window !== "undefined" && window.innerWidth < 640 ? "Agenda" : "Month"
  );
  const [search, setSearch] = useState("");
  const [filterEmployee, setFilterEmployee] = useState("all");
  const [showScheduleDialog, setShowScheduleDialog] = useState(false);
  const [selectedDate, setSelectedDate] = useState<string | null>(routeSearch.date || null);
  const [focusDate, setFocusDate] = useState<Date>(() => {
    if (routeSearch.date) {
      const parsed = new Date(routeSearch.date);
      if (!Number.isNaN(parsed.getTime())) return parsed;
    }
    return new Date(today.getFullYear(), today.getMonth(), today.getDate());
  });
  const [initialScheduleDate, setInitialScheduleDate] = useState<string | undefined>(undefined);
  const [eventToEdit, setEventToEdit] = useState<CalendarEvent | null>(null);

  useEffect(() => {
    if (routeSearch.date) {
      setSelectedDate(routeSearch.date);
      const parsed = new Date(routeSearch.date);
      if (!Number.isNaN(parsed.getTime())) {
        setCurrentYear(parsed.getFullYear());
        setCurrentMonth(parsed.getMonth());
      }
    }
  }, [routeSearch.date]);

  const handleScheduleForDate = (dateStr: string) => {
    setEventToEdit(null);
    setInitialScheduleDate(dateStr);
    setShowScheduleDialog(true);
  };

  const handleEditEvent = (event: CalendarEvent) => {
    setEventToEdit(event);
    setInitialScheduleDate(undefined);
    setShowScheduleDialog(true);
  };

  // Expand the query range by 7 days on both ends so events falling into adjacent days
  // or spanning across timezone boundaries are reliably fetched for month view and day popup
  const monthStart = new Date(currentYear, currentMonth, 1 - 7, 0, 0, 0).toISOString();
  const monthEnd = new Date(currentYear, currentMonth + 1, 7, 23, 59, 59).toISOString();

  const {
    data: eventsData,
    isLoading,
    isError,
    refetch,
    isFetching,
  } = useCalendarEvents({
    start: monthStart,
    end: monthEnd,
    ...(filterEmployee !== "all" ? { employeeId: filterEmployee } : {}),
  });

  const { data: empData } = useEmployees(undefined, { enabled: true });
  const apiEmployees = empData?.employees ?? [];

  const allEvents: CalendarEvent[] = eventsData?.events ?? [];
  const query = search.trim().toLowerCase();
  const events = query
    ? allEvents.filter((e) =>
        e.title.toLowerCase().includes(query) ||
        (e.description && e.description.toLowerCase().includes(query)) ||
        (e.caseName && e.caseName.toLowerCase().includes(query)) ||
        (e.clientName && e.clientName.toLowerCase().includes(query))
      )
    : allEvents;

  const selectedDateEvents = useMemo(() => {
    if (!selectedDate) return [];
    return allEvents.filter((e) => getLocalDateKey(e.start) === selectedDate);
  }, [selectedDate, allEvents]);

  const monthNames = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ];

  const syncFocus = (d: Date) => {
    setFocusDate(d);
    setCurrentYear(d.getFullYear());
    setCurrentMonth(d.getMonth());
  };

  const prevPeriod = () => {
    if (view === "Week") {
      syncFocus(new Date(focusDate.getFullYear(), focusDate.getMonth(), focusDate.getDate() - 7));
    } else if (view === "Day") {
      syncFocus(new Date(focusDate.getFullYear(), focusDate.getMonth(), focusDate.getDate() - 1));
    } else {
      const d = new Date(currentYear, currentMonth - 1, 1);
      syncFocus(d);
    }
  };
  const nextPeriod = () => {
    if (view === "Week") {
      syncFocus(new Date(focusDate.getFullYear(), focusDate.getMonth(), focusDate.getDate() + 7));
    } else if (view === "Day") {
      syncFocus(new Date(focusDate.getFullYear(), focusDate.getMonth(), focusDate.getDate() + 1));
    } else {
      const d = new Date(currentYear, currentMonth + 1, 1);
      syncFocus(d);
    }
  };
  const goToday = () => {
    syncFocus(new Date(today.getFullYear(), today.getMonth(), today.getDate()));
  };

  const firstDay = new Date(currentYear, currentMonth, 1);
  const startDayOfWeek = firstDay.getDay();
  const adjustedStart = startDayOfWeek === 0 ? 6 : startDayOfWeek - 1;
  const daysInMonth = new Date(currentYear, currentMonth + 1, 0).getDate();
  const daysInPrevMonth = new Date(currentYear, currentMonth, 0).getDate();

  const todayStr = getLocalDateKey(today);

  const days: { day: number; month: "prev" | "current" | "next"; dateStr: string }[] = [];
  for (let i = adjustedStart - 1; i >= 0; i--) {
    const d = daysInPrevMonth - i;
    const prevDate = new Date(currentYear, currentMonth - 1, d);
    days.push({ day: d, month: "prev", dateStr: getLocalDateKey(prevDate) });
  }
  for (let d = 1; d <= daysInMonth; d++) {
    const curDate = new Date(currentYear, currentMonth, d);
    days.push({ day: d, month: "current", dateStr: getLocalDateKey(curDate) });
  }
  const remaining = 42 - days.length;
  for (let d = 1; d <= remaining; d++) {
    const nextDate = new Date(currentYear, currentMonth + 1, d);
    days.push({ day: d, month: "next", dateStr: getLocalDateKey(nextDate) });
  }

  const eventsByDayKey: Record<string, CalendarEvent[]> = {};
  for (const e of events) {
    const key = getLocalDateKey(e.start);
    if (!key) continue;
    if (!eventsByDayKey[key]) eventsByDayKey[key] = [];
    eventsByDayKey[key]!.push(e);
  }

  const agendaEvents = events
    .filter((e) => {
      const d = new Date(e.start);
      return d.getMonth() === currentMonth && d.getFullYear() === currentYear;
    })
    .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());

  const hearingCount = agendaEvents.filter(
    (e) => e.type === "hearing" && e.hearingStatus !== "cancelled"
  ).length;

  // Week days (Mon - Sun) for focusDate
  const weekDays = useMemo(() => {
    const dayOfWeek = focusDate.getDay();
    const mondayOffset = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    const monday = new Date(focusDate.getFullYear(), focusDate.getMonth(), focusDate.getDate() + mondayOffset);
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
      return {
        date: d,
        dateStr: getLocalDateKey(d),
        dayNum: d.getDate(),
        weekday: WEEKDAYS[i]!,
      };
    });
  }, [focusDate]);

  const focusDateStr = getLocalDateKey(focusDate);
  const headerTitle =
    view === "Week"
      ? `${weekDays[0]!.date.toLocaleDateString("en-IN", { day: "numeric", month: "short" })} – ${weekDays[6]!.date.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}`
      : view === "Day"
      ? focusDate.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" })
      : `${monthNames[currentMonth]} ${currentYear}`;

  return (
    <div>
      <PageHeader
        breadcrumb={[{ label: "SS Associates", to: "/" }, { label: "Calendar" }]}
        title={headerTitle}
        subtitle={`${events.filter((e) => e.hearingStatus !== "cancelled").length} active events · ${hearingCount} hearings this month`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-muted/50 px-3 py-1 text-caption font-medium">
              <span className="size-2 rounded-full bg-primary" />
              <span>Firm Calendar</span>
            </span>
            <select
              value={filterEmployee}
              onChange={(e) => setFilterEmployee(e.target.value)}
              className="h-11 rounded-md border border-border bg-card px-3 text-helper outline-none transition-colors focus:border-primary"
            >
              <option value="all">All employees</option>
              {apiEmployees.map((emp) => (
                <option key={emp._id} value={emp._id}>{emp.name}</option>
              ))}
            </select>
            <Button className="gradient-primary rounded-md text-primary-foreground shadow-soft transition-transform duration-200 hover:-translate-y-0.5" onClick={() => setShowScheduleDialog(true)}>
              <Plus size={17} strokeWidth={2} />
              New event
            </Button>
          </div>
        }
      />

      <div className="mb-4 sm:mb-6 flex flex-col gap-3 sm:gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="inline-flex rounded-pill border border-border bg-card p-1 shadow-soft self-start sm:self-auto">
          {["Month", "Week", "Day", "Agenda"].map((v) => (
            <button
              key={v}
              onClick={() => setView(v)}
              className={`min-h-9 sm:min-h-11 rounded-pill px-2.5 sm:px-4 text-xs sm:text-helper font-medium transition-all duration-200 ${
                view === v ? "gradient-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {v}
            </button>
          ))}
        </div>

        {/* Search events */}
        <label className="flex min-w-0 flex-1 items-center gap-2.5 sm:gap-3 rounded-pill border border-border bg-card px-3 sm:px-4 py-2 sm:py-2.5 shadow-soft sm:max-w-xs">
          <Search size={16} strokeWidth={1.75} className="shrink-0 text-muted-foreground" />
          <input
            type="search"
            aria-label="Search events"
            placeholder="Search hearings or cases…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="min-w-0 flex-1 bg-transparent text-xs sm:text-helper outline-none"
          />
        </label>

        <div className="flex items-center gap-2 self-end sm:self-auto">
          <Button variant="outline" size="sm" className="rounded-md h-9 px-2.5" onClick={prevPeriod} aria-label={`Previous ${view.toLowerCase()}`}><ChevronLeft size={16} /></Button>
          <Button variant="outline" size="sm" className="rounded-md h-9 px-3 text-xs" onClick={goToday}>Today</Button>
          <Button variant="outline" size="sm" className="rounded-md h-9 px-2.5" onClick={nextPeriod} aria-label={`Next ${view.toLowerCase()}`}><ChevronRight size={16} /></Button>
        </div>
      </div>

      <ul className="mb-4 flex flex-wrap items-center gap-2.5 sm:gap-4 rounded-xl border border-border bg-card p-2.5 sm:p-3">
        {LEGEND.map((l) => (
          <li key={l.label} className="flex items-center gap-1.5 sm:gap-2 text-[11px] sm:text-caption text-muted-foreground">
            <span className={`size-2 sm:size-2.5 rounded-full ${l.cls}`} />{l.label}
          </li>
        ))}
      </ul>

      {isLoading && (
        <div className="rounded-lg border border-border bg-card p-6 shadow-soft animate-pulse">
          <div className="grid grid-cols-7 gap-2">
            {Array.from({ length: 42 }).map((_, i) => (
              <div key={i} className="min-h-24 rounded-md bg-muted/50" />
            ))}
          </div>
        </div>
      )}

      {isError && eventsData && (
        <StaleDataBanner
          message="Could not refresh the latest calendar events from the server. Showing cached schedule."
          onRefresh={() => refetch()}
          isRefreshing={isFetching}
          className="mb-4"
        />
      )}

      {isError && !eventsData && (
        <ErrorState
          title="Failed to load calendar"
          description="Could not connect to the server to retrieve your hearings and events."
          onRetry={() => refetch()}
          isRetrying={isFetching}
        />
      )}

      {!isLoading && (!isError || Boolean(eventsData)) && (
        <>
          {view === "Agenda" ? (
            <div className="rounded-lg border border-border bg-card p-6 shadow-soft">
              {agendaEvents.length === 0 ? (
                <div className="py-16 text-center">
                  <CalendarDays size={32} strokeWidth={1.5} className="mx-auto text-muted-foreground/40" />
                  <p className="mt-3 text-helper text-muted-foreground">No events this month</p>
                </div>
              ) : (
                <div className="space-y-6">
                  {Object.entries(
                    agendaEvents.reduce<Record<string, typeof agendaEvents>>((acc, ev) => {
                      const k = getLocalDateKey(new Date(ev.start));
                      if (!acc[k]) acc[k] = [];
                      acc[k].push(ev);
                      return acc;
                    }, {}),
                  ).map(([dateKey, dayEvents]) => {
                    const heading = new Date(dateKey + "T00:00:00").toLocaleDateString("en-IN", {
                      weekday: "long",
                      day: "numeric",
                      month: "long",
                      year: "numeric",
                    });
                    return (
                      <section key={dateKey} className="space-y-3">
                        <div className="flex items-center justify-between border-b border-border/60 pb-1.5">
                          <h3 className="text-xs font-semibold uppercase tracking-wide text-primary">
                            {heading}
                          </h3>
                          <span className="text-[11px] text-muted-foreground">
                            {dayEvents.length} item{dayEvents.length === 1 ? "" : "s"}
                          </span>
                        </div>
                        <ol className="relative space-y-3 border-l border-border pl-6">
                          {dayEvents.map((e) => (
                            <li key={e._id} className="relative">
                              <span className={`absolute top-2 -left-[1.9rem] size-2.5 rounded-full ring-4 ring-card ${LEGEND.find((l) => l.label.toLowerCase().includes(e.type.replace("_", " ")))?.cls ?? "bg-muted"}`} />
                              <div className="rounded-md border border-border bg-card p-4">
                                <div className="flex items-center justify-between gap-3">
                                  <div>
                                    <p className={`font-medium ${e.hearingStatus === "cancelled" ? "line-through opacity-60" : ""}`}>{e.title}</p>
                                    <p className="num mt-0.5 text-caption text-muted-foreground">
                                      {e.allDay ? "All day" : new Date(e.start).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}
                                      {e.end && ` - ${new Date(e.end).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}`}
                                    </p>
                                  </div>
                                  <div className="flex items-center gap-2 text-right">
                                    <span className={`rounded-pill px-2 py-0.5 text-caption font-medium ${getEventCls(e.type)}`}>
                                      {e.type.replace("_", " ")}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => handleEditEvent(e)}
                                      className="rounded p-1 text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors"
                                      title="Edit / Reschedule event"
                                      aria-label="Edit / Reschedule event"
                                    >
                                      <Pencil size={13} />
                                    </button>
                                  </div>
                                </div>
                              </div>
                            </li>
                          ))}
                        </ol>
                      </section>
                    );
                  })}
                </div>
              )}
            </div>
          ) : view === "Week" ? (
            <div className="rounded-lg border border-border bg-card p-3 sm:p-5 shadow-soft">
              <div className="grid grid-cols-1 md:grid-cols-7 gap-3">
                {weekDays.map((wd) => {
                  const isToday = wd.dateStr === todayStr;
                  const wEvents = (eventsByDayKey[wd.dateStr] ?? []).slice().sort(
                    (a, b) => new Date(a.start).getTime() - new Date(b.start).getTime()
                  );
                  return (
                    <div
                      key={wd.dateStr}
                      onClick={() => setSelectedDate(wd.dateStr)}
                      className={`min-h-[140px] md:min-h-[260px] rounded-lg border p-2.5 cursor-pointer transition-colors ${
                        isToday ? "border-primary bg-primary/5" : "border-border bg-background/50 hover:border-primary/40"
                      }`}
                    >
                      <div className="flex items-center justify-between pb-2 mb-2 border-b border-border/60">
                        <span className="text-xs font-semibold uppercase text-muted-foreground">
                          {wd.weekday}
                        </span>
                        <span
                          className={`num inline-flex size-6 items-center justify-center rounded-full text-xs font-semibold ${
                            isToday ? "gradient-primary text-primary-foreground" : "text-foreground"
                          }`}
                        >
                          {wd.dayNum}
                        </span>
                      </div>
                      <div className="space-y-1.5">
                        {wEvents.length === 0 ? (
                          <p className="text-[11px] text-muted-foreground/60 py-2 text-center">No events</p>
                        ) : (
                          wEvents.map((e) => {
                            const isCancelled = e.hearingStatus === "cancelled";
                            const timeLabel = e.allDay
                              ? "All day"
                              : new Date(e.start).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true });
                            return (
                              <button
                                key={e._id}
                                type="button"
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  handleEditEvent(e);
                                }}
                                title={`${timeLabel} — ${e.title}`}
                                className={`w-full text-left rounded-md px-2 py-1.5 text-[11px] font-medium transition-colors ${
                                  isCancelled
                                    ? "line-through opacity-60 bg-muted/60 text-muted-foreground border border-border"
                                    : getEventCls(e.type)
                                }`}
                              >
                                <span className="block text-[10px] opacity-80">{timeLabel}</span>
                                <span className="block truncate">{e.title}</span>
                              </button>
                            );
                          })
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : view === "Day" ? (
            <div className="rounded-lg border border-border bg-card p-4 sm:p-6 shadow-soft space-y-4">
              <div className="flex items-center justify-between border-b border-border/60 pb-3">
                <div>
                  <h3 className="text-sm font-semibold text-foreground">
                    {focusDate.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    {(eventsByDayKey[focusDateStr] ?? []).length} scheduled item(s)
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => handleScheduleForDate(focusDateStr)}
                  className="gradient-primary text-primary-foreground rounded-md text-xs"
                >
                  <Plus size={14} className="mr-1" /> Schedule for this day
                </Button>
              </div>
              {(() => {
                const dayList = (eventsByDayKey[focusDateStr] ?? []).slice().sort(
                  (a, b) => new Date(a.start).getTime() - new Date(b.start).getTime()
                );
                const allDayItems = dayList.filter((e) => e.allDay);
                const timedItems = dayList.filter((e) => !e.allDay);
                const hours = Array.from({ length: 14 }, (_, idx) => idx + 8); // 08:00 to 21:00
                const earlyItems = timedItems.filter((e) => new Date(e.start).getHours() < 8);
                const lateItems = timedItems.filter((e) => new Date(e.start).getHours() > 21);

                const renderSlotEvent = (e: (typeof dayList)[number]) => {
                  const isCancelled = e.hearingStatus === "cancelled";
                  const startStr = e.allDay
                    ? "All day"
                    : new Date(e.start).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true });
                  const endStr =
                    !e.allDay && e.end
                      ? new Date(e.end).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true })
                      : "";
                  return (
                    <div
                      key={e._id}
                      onClick={() => handleEditEvent(e)}
                      className={`flex items-center justify-between gap-3 rounded-lg border p-2.5 cursor-pointer transition-colors hover:border-primary/40 ${
                        isCancelled ? "opacity-60 bg-muted/40 border-border" : "bg-background/80 border-border"
                      }`}
                    >
                      <div className="min-w-0 space-y-0.5">
                        <p className={`text-sm font-semibold text-foreground break-words ${isCancelled ? "line-through text-muted-foreground" : ""}`}>
                          {e.title}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {startStr}{endStr ? ` – ${endStr}` : ""}
                          {e.description ? ` · ${e.description}` : ""}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {isCancelled && (
                          <span className="rounded-pill bg-muted px-2 py-0.5 text-[10px] font-semibold text-muted-foreground border border-border">
                            Cancelled
                          </span>
                        )}
                        <span className={`rounded-pill px-2 py-0.5 text-caption font-medium ${getEventCls(e.type)}`}>
                          {e.type.replace("_", " ")}
                        </span>
                      </div>
                    </div>
                  );
                };

                return (
                  <div className="space-y-3">
                    {allDayItems.length > 0 && (
                      <div className="rounded-lg border border-border/70 bg-muted/20 p-3 space-y-2">
                        <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                          All Day
                        </span>
                        <div className="space-y-1.5">{allDayItems.map(renderSlotEvent)}</div>
                      </div>
                    )}
                    {earlyItems.length > 0 && (
                      <div className="rounded-lg border border-border/70 bg-muted/10 p-3 space-y-2">
                        <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                          Before 8:00 AM
                        </span>
                        <div className="space-y-1.5">{earlyItems.map(renderSlotEvent)}</div>
                      </div>
                    )}
                    <div className="divide-y divide-border/60 rounded-lg border border-border/70 overflow-hidden">
                      {hours.map((hour) => {
                        const slotEvents = timedItems.filter((e) => new Date(e.start).getHours() === hour);
                        const labelDate = new Date(2026, 0, 1, hour, 0);
                        const hourLabel = labelDate.toLocaleTimeString("en-IN", {
                          hour: "numeric",
                          minute: "2-digit",
                          hour12: true,
                        });
                        return (
                          <div
                            key={hour}
                            className="grid grid-cols-[84px_1fr] min-h-[52px] bg-card/60 hover:bg-muted/20 transition-colors"
                          >
                            <div className="border-r border-border/60 px-2.5 py-2 text-[11px] font-medium text-muted-foreground num text-right">
                              {hourLabel}
                            </div>
                            <div
                              onClick={() => {
                                if (slotEvents.length === 0) handleScheduleForDate(focusDateStr);
                              }}
                              className="p-1.5 space-y-1.5 cursor-pointer"
                            >
                              {slotEvents.map(renderSlotEvent)}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    {lateItems.length > 0 && (
                      <div className="rounded-lg border border-border/70 bg-muted/10 p-3 space-y-2">
                        <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                          After 9:00 PM
                        </span>
                        <div className="space-y-1.5">{lateItems.map(renderSlotEvent)}</div>
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>
          ) : (
            <div className="rounded-lg border border-border bg-card p-2 sm:p-6 shadow-soft">
              <div className="grid grid-cols-7 gap-1 sm:gap-2 pb-2 sm:pb-3 text-xs font-semibold text-muted-foreground uppercase tracking-wider text-center">
                {WEEKDAYS.map((d) => (
                  <div key={d} className="px-0.5 sm:px-2 text-[11px] sm:text-xs">
                    <span className="hidden sm:inline">{d}</span>
                    <span className="sm:hidden">{d.slice(0, 1)}</span>
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-7 gap-1 sm:gap-2">
                {days.map((d, i) => {
                  const inMonth = d.month === "current";
                  const dateStr = d.dateStr;
                  const isToday = dateStr === todayStr;
                  const isSelected = selectedDate === dateStr;
                  const dayEvents = inMonth ? (eventsByDayKey[dateStr] ?? []) : [];
                  return (
                    <div
                      key={i}
                      onClick={() => inMonth && setSelectedDate(dateStr)}
                      className={`min-h-[58px] sm:min-h-24 sm:p-2 p-1 rounded-md border transition-all duration-150 ${
                        isSelected
                          ? "border-primary bg-primary/10 shadow-sm"
                          : inMonth
                          ? "border-border bg-card hover:bg-accent/60 hover:border-primary/50 cursor-pointer shadow-soft"
                          : "border-transparent bg-muted/40 cursor-default"
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className={`num inline-flex size-5 sm:size-6 items-center justify-center rounded-full text-xs sm:text-[13px] ${
                          isToday ? "gradient-primary font-semibold text-primary-foreground" : inMonth ? "text-foreground font-medium" : "text-muted-foreground/40"
                        }`}>
                          {d.day}
                        </span>
                        {dayEvents.length > 0 && (
                          <span className="sm:hidden text-[9px] font-bold num text-primary px-1 rounded-full bg-primary/10">
                            {dayEvents.length}
                          </span>
                        )}
                      </div>

                      {/* Desktop event pills */}
                      <div className="hidden sm:block mt-1.5 space-y-1">
                        {dayEvents.slice(0, 3).map((e) => {
                          const isCancelled = e.hearingStatus === "cancelled";
                          const pillText = e.allDay
                            ? e.title
                            : `${new Date(e.start).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }).slice(0, 5)} ${e.title}`;
                          const tooltipText = [
                            pillText,
                            e.clientName ? `Client: ${e.clientName}` : "",
                            isCancelled ? "(Cancelled)" : "",
                          ].filter(Boolean).join(" · ");
                          return (
                            <p
                              key={e._id}
                              title={tooltipText}
                              className={`line-clamp-2 whitespace-normal break-words rounded-sm px-1.5 py-0.5 text-[11px] font-medium leading-tight ${
                                isCancelled
                                  ? "line-through opacity-55 bg-muted/60 text-muted-foreground border border-border/60"
                                  : getEventCls(e.type)
                              }`}
                            >
                              {pillText}
                            </p>
                          );
                        })}
                        {dayEvents.length > 3 && (
                          <p className="truncate rounded-sm px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                            +{dayEvents.length - 3} more
                          </p>
                        )}
                      </div>

                      {/* Mobile event indicator dots */}
                      <div className="sm:hidden mt-1 flex flex-wrap gap-0.5 justify-center">
                        {dayEvents.slice(0, 3).map((e) => (
                          <span
                            key={e._id}
                            className={`size-1.5 rounded-full ${
                              e.type === "hearing"
                                ? "bg-amber-500"
                                : e.type === "task"
                                ? "bg-indigo-500"
                                : e.type === "call_reminder"
                                ? "bg-violet-500"
                                : "bg-primary"
                            }`}
                          />
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}

      <p className="mt-4 flex items-center gap-2 text-helper text-muted-foreground">
        <CalendarDays size={16} strokeWidth={1.75} />
        {isAdmin ? "Admin view — select employee from dropdown to filter" : "Showing your personal calendar"}
      </p>

      {showScheduleDialog && (
        <ScheduleHearingDialog
          open={showScheduleDialog}
          onClose={() => {
            setShowScheduleDialog(false);
            setInitialScheduleDate(undefined);
            setEventToEdit(null);
          }}
          initialDate={initialScheduleDate}
          eventToEdit={eventToEdit}
        />
      )}

      <DayDetailsDialog
        open={!!selectedDate}
        onClose={() => setSelectedDate(null)}
        dateStr={selectedDate || ""}
        events={selectedDateEvents}
        onScheduleEvent={handleScheduleForDate}
        onEditEvent={handleEditEvent}
      />
    </div>
  );
}
