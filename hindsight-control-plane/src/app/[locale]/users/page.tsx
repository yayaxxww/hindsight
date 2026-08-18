"use client";

import { useCallback, useEffect, useState } from "react";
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
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "sonner";
import { withBasePath } from "@/lib/base-path";
import { cn } from "@/lib/utils";
import { KeyRound, MoreHorizontal, RefreshCw, Shield, UserPlus } from "lucide-react";

interface UserInfo {
  username: string;
  role: string;
  schema_name: string;
}

const ROLE_LEVELS: Record<string, number> = { member: 1, admin: 2, superadmin: 3 };

export default function UsersPage() {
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
          ? `已将 ${u.username} 提升为管理员`
          : `已将 ${u.username} 降级为成员`
      );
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
        setCreateOpen(false);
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
          <CardContent className="p-8 text-center">
            <p className="text-muted-foreground">无权访问，用户管理仅对管理员开放。</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background p-6">
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold">用户管理</h1>
            <p className="text-sm text-muted-foreground mt-1">
              管理用户角色与凭据
            </p>
          </div>
          <Button onClick={() => setCreateOpen(true)}>
            <UserPlus className="w-4 h-4 mr-2" />
            新建用户
          </Button>
        </div>

        {/* User table */}
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>用户名</TableHead>
                  <TableHead>角色</TableHead>
                  <TableHead>空间（schema）</TableHead>
                  <TableHead className="w-16 text-right">操作</TableHead>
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
                          ? "超级管理员"
                          : u.role === "admin"
                            ? "管理员"
                            : "成员"}
                      </span>
                    </TableCell>
                    <TableCell className="text-muted-foreground text-sm font-mono">
                      {u.schema_name}
                    </TableCell>
                    <TableCell className="text-right">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon" className="h-8 w-8">
                            <MoreHorizontal className="h-4 w-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-40">
                          <DropdownMenuLabel className="text-xs text-muted-foreground">
                            {u.username}
                          </DropdownMenuLabel>
                          <DropdownMenuSeparator />
                          {canManageRole(u) && u.role === "member" && (
                            <DropdownMenuItem onClick={() => changeRole(u, "admin")}>
                              <Shield className="w-4 h-4 mr-2" />
                              提升权限
                            </DropdownMenuItem>
                          )}
                          {canManageRole(u) && u.role === "admin" && (
                            <DropdownMenuItem onClick={() => changeRole(u, "member")}>
                              <RefreshCw className="w-4 h-4 mr-2" />
                              降级权限
                            </DropdownMenuItem>
                          )}
                          {canReset(u) && (
                            <>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem onClick={() => setResetTarget(u)}>
                                <KeyRound className="w-4 h-4 mr-2" />
                                重置密码
                              </DropdownMenuItem>
                              <DropdownMenuItem onClick={() => resetUserKey(u)}>
                                <RefreshCw className="w-4 h-4 mr-2" />
                                重置 Key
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

      {/* Create user dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>新建用户</DialogTitle>
            <DialogDescription>新用户将获得独立的空间（schema）。</DialogDescription>
          </DialogHeader>
          <form onSubmit={createUser} className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-sm font-medium">用户名</label>
              <Input
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                placeholder="zhangsan"
                required
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">密码</label>
              <Input
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="至少 8 位"
                required
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">角色</label>
              <Select value={newRole} onValueChange={setNewRole}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="member">成员</SelectItem>
                  <SelectItem value="admin">管理员</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setCreateOpen(false)}
              >
                取消
              </Button>
              <Button type="submit" disabled={creating || !newUsername || !newPassword}>
                {creating ? "创建中..." : "创建"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Reset password dialog */}
      <Dialog open={resetTarget !== null} onOpenChange={(open) => !open && setResetTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>重置 {resetTarget?.username} 的密码</DialogTitle>
            <DialogDescription>新密码至少 8 位，重置后旧密码立即失效。</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <Input
              type="password"
              value={resetPassword}
              onChange={(e) => setResetPassword(e.target.value)}
              placeholder="新密码（至少 8 位）"
            />
            <DialogFooter>
              <Button variant="outline" onClick={() => setResetTarget(null)}>
                取消
              </Button>
              <Button
                disabled={resetting || resetPassword.length < 8}
                onClick={resetUserPassword}
              >
                {resetting ? "重置中..." : "确认重置"}
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
