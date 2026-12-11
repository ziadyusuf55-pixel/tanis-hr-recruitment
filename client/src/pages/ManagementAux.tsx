import { canDo, whoCan } from "@/lib/access";
import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { Clock, Play, Square, Coffee, UserCheck } from "lucide-react";

const BRAND = "#FF6A13";

export default function ManagementAux() {
  const utils = trpc.useUtils();
  const { data: agents = [], isLoading } = trpc.timeTracking.mgmtAuxAgents.useQuery();
  const clockIn = trpc.timeTracking.mgmtAuxClockIn.useMutation({
    onSuccess: () => { toast.success("Clocked in"); utils.timeTracking.mgmtAuxAgents.invalidate(); },
    onError: (e) => toast.error(e.message),
  });
  const clockOut = trpc.timeTracking.mgmtAuxClockOut.useMutation({
    onSuccess: () => { toast.success("Clocked out"); utils.timeTracking.mgmtAuxAgents.invalidate(); },
    onError: (e) => toast.error(e.message),
  });
  const startBreak = trpc.timeTracking.mgmtAuxStartBreak.useMutation({
    onSuccess: () => { toast.success("Break started"); utils.timeTracking.mgmtAuxAgents.invalidate(); },
    onError: (e) => toast.error(e.message),
  });
  const endBreak = trpc.timeTracking.mgmtAuxEndBreak.useMutation({
    onSuccess: () => { toast.success("Break ended"); utils.timeTracking.mgmtAuxAgents.invalidate(); },
    onError: (e) => toast.error(e.message),
  });

  const [breakType, setBreakType] = useState<Record<string, string>>({});

  const fmtDur = (ms: number) => {
    const h = Math.floor(ms / 3600000);
    const m = Math.floor((ms % 3600000) / 60000);
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
  };

  type MgmtAgent = {
    traineeCode: string; fullName: string | null; jobTitle: string | null;
    agentStatus: string | null; teamLeader: string | null;
    clockedIn: boolean; clockInTime: number | null;
    onBreak: boolean; breakStartTime: number | null; breakType: string | null;
  };

  return (
    <div className="p-4 sm:p-6 space-y-4">
      <div>
        <h1 className="text-xl font-bold flex items-center gap-2">
          <UserCheck className="w-5 h-5" style={{ color: BRAND }} /> Management AUX
        </h1>
        <p className="text-xs text-muted-foreground">
          Clock in/out and manage breaks for agents with the "Must Log AUX" flag.
          These agents cannot use Time Tracking themselves — their attendance is managed here.
        </p>
      </div>

      {isLoading && <p className="text-sm text-muted-foreground py-8 text-center">Loading...</p>}

      {!isLoading && (agents as MgmtAgent[]).length === 0 && (
        <Card><CardContent className="py-12 text-center text-muted-foreground text-sm">
          No agents are flagged with "Must Log AUX". Set the flag on an agent's workforce record to manage their attendance here.
        </CardContent></Card>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {(agents as MgmtAgent[]).map((a) => (
          <Card key={a.traineeCode} className="relative">
            <CardContent className="p-4 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-semibold text-sm">{a.fullName || a.traineeCode}</p>
                  <p className="text-xs text-muted-foreground">{a.jobTitle ?? "—"} · {a.traineeCode}</p>
                  {a.teamLeader && <p className="text-xs text-muted-foreground">TL: {a.teamLeader}</p>}
                </div>
                <div className="flex flex-col items-end gap-1">
                  {a.clockedIn ? (
                    <Badge className="bg-emerald-100 text-emerald-700 border-emerald-200" variant="outline">
                      <Clock className="w-3 h-3 mr-1" /> Clocked In
                    </Badge>
                  ) : (
                    <Badge variant="outline" className="text-muted-foreground">Offline</Badge>
                  )}
                  {a.onBreak && (
                    <Badge className="bg-amber-100 text-amber-700 border-amber-200" variant="outline">
                      <Coffee className="w-3 h-3 mr-1" /> {a.breakType ?? "Break"}
                    </Badge>
                  )}
                </div>
              </div>

              {a.clockedIn && a.clockInTime && (
                <p className="text-xs text-muted-foreground">Since {new Date(a.clockInTime).toLocaleTimeString()} ({fmtDur(Date.now() - a.clockInTime)})</p>
              )}

              <div className="flex flex-wrap gap-2">
                {!a.clockedIn && (
                  <Button title={whoCan("timeTracking.mgmtAuxClockIn")} size="sm" className="text-white h-8" style={{ background: "#059669" }}
                    disabled={!canDo("timeTracking.mgmtAuxClockIn") || clockIn.isPending}
                    onClick={() => clockIn.mutate({ traineeCode: a.traineeCode })}>
                    <Play className="w-3.5 h-3.5 mr-1" /> Clock In
                  </Button>
                )}
                {a.clockedIn && !a.onBreak && (
                  <>
                    <Button title={whoCan("timeTracking.mgmtAuxClockOut")} size="sm" variant="destructive" className="h-8"
                      disabled={!canDo("timeTracking.mgmtAuxClockOut") || clockOut.isPending}
                      onClick={() => clockOut.mutate({ traineeCode: a.traineeCode })}>
                      <Square className="w-3.5 h-3.5 mr-1" /> Clock Out
                    </Button>
                    <div className="flex items-center gap-1">
                      <select className="border rounded px-1.5 py-1 text-xs bg-background h-8"
                        value={breakType[a.traineeCode] ?? "break"}
                        onChange={e => setBreakType({ ...breakType, [a.traineeCode]: e.target.value })}>
                        <option value="break">Break</option>
                        <option value="meeting">Meeting</option>
                        <option value="coaching">Coaching</option>
                        <option value="prayer">Prayer</option>
                        <option value="other">Other</option>
                      </select>
                      <Button title={whoCan("timeTracking.mgmtAuxStartBreak")} size="sm" variant="outline" className="h-8"
                        disabled={!canDo("timeTracking.mgmtAuxStartBreak") || startBreak.isPending}
                        onClick={() => startBreak.mutate({ traineeCode: a.traineeCode, auxType: (breakType[a.traineeCode] ?? "break") as "break" | "meeting" | "coaching" | "prayer" | "other" })}>
                        <Coffee className="w-3.5 h-3.5 mr-1" /> Start
                      </Button>
                    </div>
                  </>
                )}
                {a.onBreak && (
                  <Button title={whoCan("timeTracking.mgmtAuxEndBreak")} size="sm" className="text-white h-8" style={{ background: BRAND }}
                    disabled={!canDo("timeTracking.mgmtAuxEndBreak") || endBreak.isPending}
                    onClick={() => endBreak.mutate({ traineeCode: a.traineeCode })}>
                    End Break {a.breakStartTime ? `(${fmtDur(Date.now() - a.breakStartTime)})` : ""}
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
