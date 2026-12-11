import * as Dialog from "@radix-ui/react-dialog";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, UserRoundPlus, X } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useTranslation } from "../../../i18n";
import { useIsMobile } from "../../../hooks/use-is-mobile";
import { isTeamAdmin, useAuthStore } from "../../auth/auth-store";
import { changeMember, currentUser, listMembers } from "../../auth/member-api";
import { Avatar, AvatarIdentities } from "./avatar";
import "./join-requests-entry.css";

/** Review incoming crew applications without leaving the conversation list. */
export function JoinRequestsEntry() {
  const { t } = useTranslation();
  const user = useAuthStore(s => s.user);
  const online = useAuthStore(s => s.sessionMode === "online");
  const canManage = online && isTeamAdmin(user);
  const count = canManage ? user?.team?.pending_request_count ?? 0 : 0;
  const mobile = useIsMobile();
  const [open,setOpen] = useState(false);
  const [busyIds,setBusyIds] = useState<Set<string>>(() => new Set());
  const [error,setError] = useState<string | null>(null);
  const [feedback,setFeedback] = useState("");
  const [position,setPosition] = useState<CSSProperties>({});
  const trigger = useRef<HTMLButtonElement>(null);
  const client = useQueryClient();
  const [searchParams,setSearchParams] = useSearchParams();
  const queryKey = ["team","join-requests",user?.id];
  const requests = useInfiniteQuery({
    queryKey, initialPageParam:"", enabled:canManage && open,
    queryFn:({pageParam}) => listMembers(pageParam,"pending"),
    getNextPageParam:page => page.next_cursor ?? undefined,
  });
  useEffect(() => {
    if (!canManage) setOpen(false);
    else if (count === 0) {
      const timer = window.setTimeout(() => setOpen(false), 700);
      return () => window.clearTimeout(timer);
    }
    else if (searchParams.get("join_requests") === "1") {
      setOpen(true);
      setSearchParams(params => {params.delete("join_requests");return params;},{replace:true});
    }
  },[canManage,count,searchParams,setSearchParams]);
  useEffect(() => {
    if (!open || mobile) return;
    const place = () => {
      const rect = trigger.current?.getBoundingClientRect();
      if (rect) setPosition({left:Math.min(rect.left,Math.max(16,window.innerWidth-396)),top:Math.min(rect.bottom+8,Math.max(16,window.innerHeight-536))});
    };
    place();window.addEventListener("resize",place);
    return () => window.removeEventListener("resize",place);
  },[open,mobile]);
  async function decide(id:string,name:string,action:"approve"|"reject") {
    if (busyIds.has(id)) return;
    setBusyIds(ids => new Set(ids).add(id));setError(null);
    try {
      await changeMember(id,action);
      client.setQueryData<typeof requests.data>(queryKey,old => old ? {...old,pages:old.pages.map(page => ({...page,members:page.members.filter(member=>member.id!==id)}))} : old);
      setFeedback(t(action === "approve" ? "joinRequests.approved" : "joinRequests.rejected",{name}));
      useAuthStore.getState().replaceUser(await currentUser());
      void client.invalidateQueries({queryKey:["company","members"]});
      void client.invalidateQueries({queryKey});
    } catch {setError(t("company.updateFailed"));}
    finally {setBusyIds(ids => {const next=new Set(ids);next.delete(id);return next;});}
  }
  if (!canManage || (count === 0 && !open)) return feedback ? <span className="sr-only" role="status">{feedback}</span> : null;
  const members = requests.data?.pages.flatMap(page => page.members) ?? [];
  return <Dialog.Root open={open} onOpenChange={value => {setOpen(value);if(value){setError(null);setFeedback("");}}}>
    {count > 0 && <div className="join-req-entry">
      <Dialog.Trigger asChild><button ref={trigger} type="button" className="join-req-btn" aria-label={t("joinRequests.entry",{count})}>
        <span className="join-req-icon"><UserRoundPlus size={16} aria-hidden="true" /></span>
        <span className="join-req-label">{t("joinRequests.entryLabel")}</span><span className="join-req-count" aria-hidden="true">{count}</span><ChevronRight size={16} aria-hidden="true" />
      </button></Dialog.Trigger>
    </div>}
    <Dialog.Portal><Dialog.Overlay className="join-req-scrim" />
      <Dialog.Content className={`join-req-panel${mobile ? " is-mobile" : ""}`} style={mobile ? undefined : position}>
        <span className="join-req-grab" aria-hidden="true" />
        <header className="join-req-panel-head"><Dialog.Title>{t("joinRequests.title")}</Dialog.Title><span className="join-req-count">{count}</span><Dialog.Close className="join-req-close" aria-label={t("common.close")}><X size={16} /></Dialog.Close></header>
        <Dialog.Description className="join-req-sub">{t("joinRequests.hint")}</Dialog.Description>
        {error && <p className="join-req-error" role="alert">{error}</p>}
        {feedback && <p className="join-req-feedback" role="status">{feedback}</p>}
        {requests.isPending && <p className="join-req-empty" role="status">{t("common.loading")}</p>}
        {requests.isError && <div className="join-req-empty"><p role="alert">{t("company.loadFailed")}</p><button className="im-btn im-btn-muted" onClick={() => void requests.refetch()}>{t("common.retry")}</button></div>}
        <AvatarIdentities source="names" actors={members.map(member=>({type:"user",id:member.id,display_name:member.display_name,avatar_version:member.avatar_version}))}>
          <ul className="join-req-list">{members.map(member => <li className="join-req-row" key={member.id}>
            <Avatar id={member.id} size={38} />
            <div className="join-req-who"><strong>{member.display_name || member.username}</strong><span>@{member.username}</span></div>
            <div className="join-req-actions"><button type="button" className="join-req-reject" disabled={busyIds.has(member.id)} onClick={() => void decide(member.id,member.display_name || member.username,"reject")}>{t("joinRequests.reject")}</button><button type="button" className="join-req-approve" disabled={busyIds.has(member.id)} onClick={() => void decide(member.id,member.display_name || member.username,"approve")}>{t("company.approve")}</button></div>
          </li>)}</ul>
        </AvatarIdentities>
        {requests.hasNextPage && <button className="join-req-more" disabled={requests.isFetchingNextPage} onClick={() => void requests.fetchNextPage()}>{t("company.more")}</button>}
        {!requests.isPending && !requests.isError && members.length === 0 && !requests.hasNextPage && <p className="join-req-empty">{t("joinRequests.empty")}</p>}
        <footer className="join-req-foot"><span>{t("joinRequests.inviteHint")}</span><Link to="/settings/company" onClick={() => setOpen(false)}>{t("company.title")} ›</Link></footer>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
