"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Card,
  CardContent,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { BankSelector } from "@/components/bank-selector";
import { Sidebar } from "@/components/sidebar";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "sonner";
import { withBasePath } from "@/lib/base-path";
import { bankRoute } from "@/lib/bank-url";
import { useBank } from "@/lib/bank-context";
import { cn } from "@/lib/utils";
import { Copy, KeyRound, MoreHorizontal, RefreshCw, Shield, UserPlus } from "lucide-react";

interface UserInfo {
  username: string;
  role: string;
  schema_name: string;
  api_key?: string | null;
}

const ROLE_LEVELS: Record<string, number> = { member: 1, admin: 2, superadmin: 3 };

// Show a masked key like "hk_3Lk7...9tE2" in the table; copy uses the full value.
function maskKey(key?: string | null): string {
  if (!key) return "—";
  if (key.length <= 12) return key;
  return `${key.slice(0, 4)}…${key.slice(-4)}`;
}

export default function UsersPage() {
  const t = useTranslations("users");
  const router = useRouter();
  const { currentBank } = useBank();
  const [me, setMe] = useState<UserInfo | null>(null);
  const [users, setUsers] = useState<UserInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [denied, setDenied] = useState(false);

  // Create-user dialog
  const [createOpen, setCreateOpen] = useState(false);
  const [newUsername, setNewUsername] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newRole, setNewRole] = useState<string>("member");
  const [creating, setCreating] = useState(false);

  // Reset-password dialog
  const [resetTarget, setResetTarget] = useState<UserInfo | null>(null);
  const [resetPassword, setResetPassword] = useState("");
  const [resetting, setResetting] = useState(false);

  // New-key dialog (after rotating a key — shown once, with a copy button)
  const [newKey, setNewKey] = useState<{ username: string; key: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const meRes = await fetch(withBasePath("/api/auth/me"));
      if (meRes.status !== 200) {
        setDenied(true);
        setLoading(false);
        return;
      }
      setMe(await meRes.json());

      const usersRes = await fetch(withBasePath("/api/auth/users"));
      if (usersRes.status === 200) {
        setUsers(await usersRes.json());
      } else {
        setDenied(true);
      }
    } catch {
      setDenied(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Sidebar clicks navigate back into the bank views (same shell, SPA).
  const handleTabChange = (tab: string) => {
    if (currentBank) {
      router.push(bankRoute(currentBank, `?view=${tab}`));
    }
  };

  const isAdmin = me?.role === "admin" || me?.role === "superadmin";
  const isSuperAdmin = me?.role === "superadmin";

  // Role management: superadmin only.
  const canManageRole = (u: UserInfo) =>
    isSuperAdmin && u.username !== me?.username && u.role !== "superadmin";

  // Password/key reset: yourself, or anyone with a strictly lower role.
  const canReset = (u: UserInfo) => {
    if (!me) return false;
    if (u.username === me.username) return true;
    return ROLE_LEVELS[u.role] < ROLE_LEVELS[me.role];
  };

  async function changeRole(u: UserInfo, role: string) {
    const res = await fetch(
      withBasePath(`/api/auth/users/${encodeURIComponent(u.username)}/role`),
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role }),
      }
    );
    const data = await res.json().catch(() => null);
    if (res.ok) {
      toast.success(
        role === "admin"
          ? t("promoted", { username: u.username })
          : t("demoted", { username: u.username })
      );
      load();
    } else {
      toast.error(data?.detail || t("operationFailed"));
    }
  }

  async function createUser(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    try {
      const res = await fetch(withBasePath("/api/auth/register"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: newUsername, password: newPassword, role: newRole }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok) {
        toast.success(t("createdUser", { username: newUsername }));
        setNewUsername("");
        setNewPassword("");
        setCreateOpen(false);
        load();
      } else {
        toast.error(data?.detail || t("operationFailed"));
      }
    } finally {
      setCreating(false);
    }
  }

  async function resetUserPassword() {
    if (!resetTarget) return;
    setResetting(true);
    try {
      const res = await fetch(
        withBasePath(`/api/auth/users/${encodeURIComponent(resetTarget.username)}/password`),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password: resetPassword }),
        }
      );
      const data = await res.json().catch(() => null);
      if (res.ok) {
        toast.success(t("resetPasswordDone", { username: resetTarget.username }));
        setResetTarget(null);
        setResetPassword("");
      } else {
        toast.error(data?.detail || t("operationFailed"));
      }
    } finally {
      setResetting(false);
    }
  }

  async function resetUserKey(u: UserInfo) {
    const res = await fetch(
      withBasePath(`/api/auth/users/${encodeURIComponent(u.username)}/key`),
      { method: "POST" }
    );
    const data = await res.json().catch(() => null);
    if (res.ok) {
      setCopied(false);
      setNewKey({ username: u.username, key: data.api_key });
      if (u.username === me?.username) {
        toast.warning(t("keyRotatedSelf"));
        setTimeout(() => {
          window.location.href = withBasePath("/login");
        }, 4000);
      }
    } else {
      toast.error(data?.detail || t("operationFailed"));
    }
  }

  // Copy with clipboard API; fall back to execCommand for non-secure
  // contexts (plain http, where navigator.clipboard is unavailable).
  async function copyText(text: string): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
        return true;
      } catch {
        return false;
      }
    }
  }

  async function copyKey() {
    if (!newKey) return;
    if (await copyText(newKey.key)) {
      setCopied(true);
      toast.success(t("keyCopied"));
    } else {
      toast.error(t("operationFailed"));
    }
  }

  async function copyUserKey(u: UserInfo) {
    if (!u.api_key) return;
    if (await copyText(u.api_key)) {
      toast.success(t("keyCopied"));
    } else {
      toast.error(t("operationFailed"));
    }
  }

  // Loading / denied states use the same shell so navigation stays inside the app.
  return (
    <div className="h-screen overflow-hidden bg-background flex flex-col">
      <div className="shrink-0">
        <BankSelector />
      </div>

      <div className="flex flex-1 min-h-0 overflow-hidden">
        <Sidebar currentTab="home" onTabChange={handleTabChange} />

        <main className="flex-1 min-w-0 overflow-y-auto">
          <div className="p-6">
            <div className="max-w-[1024px] xl:max-w-[1280px] 2xl:max-w-[1440px] mx-auto w-full">
              {loading ? (
                <div className="flex items-center justify-center h-64">
                  <Spinner size="lg" />
                </div>
              ) : denied || !isAdmin ? (
                <Card className="w-full max-w-md mx-auto mt-16">
                  <CardContent className="p-8 text-center">
                    <p className="text-muted-foreground">{t("denied")}</p>
                  </CardContent>
                </Card>
              ) : (
                <div className="space-y-6">
                  {/* Header */}
                  <div className="flex items-center justify-between">
                    <div>
                      <h1 className="text-2xl font-bold">{t("title")}</h1>
                      <p className="text-sm text-muted-foreground mt-1">
                        {t("subtitle")}
                      </p>
                    </div>
                    <Button onClick={() => setCreateOpen(true)}>
                      <UserPlus className="w-4 h-4 mr-2" />
                      {t("createUser")}
                    </Button>
                  </div>

                  {/* User table */}
                  <Card>
                    <CardContent className="p-0">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>{t("username")}</TableHead>
                            <TableHead>{t("role")}</TableHead>
                            <TableHead>{t("schema")}</TableHead>
                            <TableHead>{t("apiKey")}</TableHead>
                            <TableHead className="w-16 text-right">{t("actions")}</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {users.map((u) => (
                            <TableRow key={u.username}>
                              <TableCell className="font-medium">
                                {u.username}
                                {u.username === me?.username && (
                                  <span className="ml-2 text-xs text-muted-foreground">
                                    {t("me")}
                                  </span>
                                )}
                              </TableCell>
                              <TableCell>
                                <span
                                  className={cn(
                                    "inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium",
                                    u.role === "superadmin"
                                      ? "bg-primary text-white"
                                      : u.role === "admin"
                                        ? "bg-primary/10 text-primary"
                                        : "bg-muted text-muted-foreground"
                                  )}
                                >
                                  {(u.role === "admin" || u.role === "superadmin") && (
                                    <Shield className="w-3 h-3" />
                                  )}
                                  {u.role === "superadmin"
                                    ? t("superadmin")
                                    : u.role === "admin"
                                      ? t("admin")
                                      : t("member")}
                                </span>
                              </TableCell>
                              <TableCell className="text-muted-foreground text-sm font-mono">
                                {u.schema_name}
                              </TableCell>
                              <TableCell>
                                <div className="flex items-center gap-1.5">
                                  <code className="font-mono text-xs text-muted-foreground">
                                    {maskKey(u.api_key)}
                                  </code>
                                  {u.api_key && (
                                    <Button
                                      variant="ghost"
                                      size="icon"
                                      className="h-6 w-6"
                                      onClick={() => copyUserKey(u)}
                                      title={t("copyKey")}
                                    >
                                      <Copy className="h-3 w-3" />
                                    </Button>
                                  )}
                                </div>
                              </TableCell>
                              <TableCell className="text-right">
                                <DropdownMenu>
                                  <DropdownMenuTrigger asChild>
                                    <Button variant="ghost" size="icon" className="h-8 w-8">
                                      <MoreHorizontal className="h-4 w-4" />
                                    </Button>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent align="end" className="w-44">
                                    <DropdownMenuLabel className="text-xs text-muted-foreground">
                                      {u.username}
                                    </DropdownMenuLabel>
                                    <DropdownMenuSeparator />
                                    {canManageRole(u) && u.role === "member" && (
                                      <DropdownMenuItem onClick={() => changeRole(u, "admin")}>
                                        <Shield className="w-4 h-4 mr-2" />
                                        {t("promote")}
                                      </DropdownMenuItem>
                                    )}
                                    {canManageRole(u) && u.role === "admin" && (
                                      <DropdownMenuItem onClick={() => changeRole(u, "member")}>
                                        <RefreshCw className="w-4 h-4 mr-2" />
                                        {t("demote")}
                                      </DropdownMenuItem>
                                    )}
                                    {canReset(u) && (
                                      <>
                                        <DropdownMenuSeparator />
                                        <DropdownMenuItem onClick={() => setResetTarget(u)}>
                                          <KeyRound className="w-4 h-4 mr-2" />
                                          {t("resetPassword")}
                                        </DropdownMenuItem>
                                        <DropdownMenuItem onClick={() => resetUserKey(u)}>
                                          <RefreshCw className="w-4 h-4 mr-2" />
                                          {t("resetKey")}
                                        </DropdownMenuItem>
                                      </>
                                    )}
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </CardContent>
                  </Card>
                </div>
              )}
            </div>
          </div>
        </main>
      </div>

      {/* Create user dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("createUser")}</DialogTitle>
            <DialogDescription>{t("createUserDescription")}</DialogDescription>
          </DialogHeader>
          <form onSubmit={createUser} className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-sm font-medium">{t("username")}</label>
              <Input
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                placeholder="zhangsan"
                required
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">{t("password")}</label>
              <Input
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder={t("passwordPlaceholder")}
                required
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">{t("role")}</label>
              <Select value={newRole} onValueChange={setNewRole}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="member">{t("member")}</SelectItem>
                  <SelectItem value="admin">{t("admin")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>
                {t("cancel")}
              </Button>
              <Button type="submit" disabled={creating || !newUsername || !newPassword}>
                {creating ? t("creating") : t("create")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Reset password dialog */}
      <Dialog
        open={resetTarget !== null}
        onOpenChange={(open) => !open && setResetTarget(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t("resetPasswordTitle", { username: resetTarget?.username ?? "" })}
            </DialogTitle>
            <DialogDescription>{t("resetPasswordDescription")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <Input
              type="password"
              value={resetPassword}
              onChange={(e) => setResetPassword(e.target.value)}
              placeholder={t("newPasswordPlaceholder")}
            />
            <DialogFooter>
              <Button variant="outline" onClick={() => setResetTarget(null)}>
                {t("cancel")}
              </Button>
              <Button
                disabled={resetting || resetPassword.length < 8}
                onClick={resetUserPassword}
              >
                {resetting ? t("resetting") : t("confirmReset")}
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>

      {/* New API key dialog (shown once after rotation) */}
      <Dialog open={newKey !== null} onOpenChange={(open) => !open && setNewKey(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t("newKeyTitle", { username: newKey?.username ?? "" })}
            </DialogTitle>
            <DialogDescription>{t("newKeyDescription")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="flex items-center gap-2">
              <code className="flex-1 p-3 bg-muted rounded-lg text-sm font-mono break-all">
                {newKey?.key}
              </code>
              <Button variant="outline" size="icon" onClick={copyKey} title={t("copyKey")}>
                <Copy className="h-4 w-4" />
              </Button>
            </div>
            <DialogFooter>
              <Button onClick={() => setNewKey(null)}>{t("done")}</Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
