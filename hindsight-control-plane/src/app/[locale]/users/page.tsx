"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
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
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "sonner";
import { withBasePath } from "@/lib/base-path";
import { KeyRound, RefreshCw, UserPlus } from "lucide-react";

interface UserInfo {
  username: string;
  role: string;
  schema_name: string;
}

const ROLE_LEVELS: Record<string, number> = { member: 1, admin: 2, superadmin: 3 };
const ROLES = ["member", "admin", "superadmin"] as const;

export default function UsersPage() {
  const t = useTranslations("users");
  const [me, setMe] = useState<UserInfo | null>(null);
  const [users, setUsers] = useState<UserInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [denied, setDenied] = useState(false);

  // Create-user form
  const [newUsername, setNewUsername] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newRole, setNewRole] = useState<string>("member");
  const [creating, setCreating] = useState(false);

  // Reset-password dialog
  const [resetTarget, setResetTarget] = useState<UserInfo | null>(null);
  const [resetPassword, setResetPassword] = useState("");
  const [resetting, setResetting] = useState(false);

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

  const isAdmin = me && (me.role === "admin" || me.role === "superadmin");
  const isSuperAdmin = me?.role === "superadmin";

  // Role management: superadmin only, and never on yourself.
  const canManageRole = (u: UserInfo) => isSuperAdmin && u.username !== me?.username;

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
      toast.success(`已更新 ${u.username} 的角色`);
      load();
    } else {
      toast.error(data?.detail || "操作失败");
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
        toast.success(`已创建用户 ${newUsername}`);
        setNewUsername("");
        setNewPassword("");
        load();
      } else {
        toast.error(data?.detail || "创建失败");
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
        toast.success(`已重置 ${resetTarget.username} 的密码`);
        setResetTarget(null);
        setResetPassword("");
      } else {
        toast.error(data?.detail || "操作失败");
      }
    } finally {
      setResetting(false);
    }
  }

  async function resetUserKey(u: UserInfo) {
    if (!window.confirm(`确定重置 ${u.username} 的 API Key 吗？旧 Key 将立即失效。`)) return;
    const res = await fetch(
      withBasePath(`/api/auth/users/${encodeURIComponent(u.username)}/key`),
      { method: "POST" }
    );
    const data = await res.json().catch(() => null);
    if (res.ok) {
      toast.success(`已重置 ${u.username} 的 Key：${data.api_key}`);
      if (u.username === me?.username) {
        toast.warning("你的 Key 已变更，会话失效，即将重新登录");
        setTimeout(() => {
          window.location.href = withBasePath("/login");
        }, 2500);
      }
    } else {
      toast.error(data?.detail || "操作失败");
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  if (denied || !isAdmin) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Card className="w-full max-w-md">
          <CardHeader>
            <CardTitle>无权访问</CardTitle>
            <CardDescription>用户管理仅对管理员开放。</CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background p-6">
      <div className="max-w-5xl mx-auto space-y-6">
        <h1 className="text-2xl font-bold">用户管理</h1>

        {/* Create user */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <UserPlus className="w-5 h-5" /> 创建用户
            </CardTitle>
            <CardDescription>新用户将获得独立的空间（schema）。</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={createUser} className="flex flex-wrap items-end gap-3">
              <div className="space-y-1">
                <label className="text-sm text-muted-foreground">用户名</label>
                <Input
                  value={newUsername}
                  onChange={(e) => setNewUsername(e.target.value)}
                  placeholder="zhangsan"
                  className="w-44"
                  required
                />
              </div>
              <div className="space-y-1">
                <label className="text-sm text-muted-foreground">密码</label>
                <Input
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="至少 8 位"
                  className="w-44"
                  required
                />
              </div>
              <div className="space-y-1">
                <label className="text-sm text-muted-foreground">角色</label>
                <Select value={newRole} onValueChange={setNewRole}>
                  <SelectTrigger className="w-32">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="member">member</SelectItem>
                    <SelectItem value="admin">admin</SelectItem>
                    {isSuperAdmin && <SelectItem value="superadmin">superadmin</SelectItem>}
                  </SelectContent>
                </Select>
              </div>
              <Button type="submit" disabled={creating || !newUsername || !newPassword}>
                {creating ? "创建中..." : "创建"}
              </Button>
            </form>
          </CardContent>
        </Card>

        {/* User list */}
        <Card>
          <CardHeader>
            <CardTitle>用户列表</CardTitle>
            <CardDescription>
              角色管理仅 superadmin 可操作；密码/Key 重置限本人及更低权限。
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>用户名</TableHead>
                  <TableHead>角色</TableHead>
                  <TableHead>空间（schema）</TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {users.map((u) => (
                  <TableRow key={u.username}>
                    <TableCell className="font-medium">
                      {u.username}
                      {u.username === me?.username && (
                        <span className="ml-2 text-xs text-muted-foreground">（我）</span>
                      )}
                    </TableCell>
                    <TableCell>
                      {canManageRole(u) ? (
                        <Select value={u.role} onValueChange={(v) => changeRole(u, v)}>
                          <SelectTrigger className="w-32">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {ROLES.map((r) => (
                              <SelectItem key={r} value={r}>
                                {r}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <span className="text-sm">{u.role}</span>
                      )}
                    </TableCell>
                    <TableCell className="text-muted-foreground text-sm">{u.schema_name}</TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-2">
                        {canReset(u) && (
                          <>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => setResetTarget(u)}
                            >
                              重置密码
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => resetUserKey(u)}
                            >
                              <KeyRound className="w-3.5 h-3.5 mr-1" />
                              重置 Key
                            </Button>
                          </>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>

      {/* Reset password dialog */}
      <Dialog open={resetTarget !== null} onOpenChange={(open) => !open && setResetTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>重置 {resetTarget?.username} 的密码</DialogTitle>
            <DialogDescription>
              <RefreshCw className="inline w-4 h-4 mr-1" />
              新密码至少 8 位，重置后旧密码立即失效。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <Input
              type="password"
              value={resetPassword}
              onChange={(e) => setResetPassword(e.target.value)}
              placeholder="新密码（至少 8 位）"
            />
            <Button
              className="w-full"
              disabled={resetting || resetPassword.length < 8}
              onClick={resetUserPassword}
            >
              {resetting ? "重置中..." : "确认重置"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
