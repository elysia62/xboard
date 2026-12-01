import { NodeTelemetryPage } from "./pages/NodeTelemetry";
import { SubscriptionTemplatesPage } from "./pages/SubscriptionTemplates";
import { api, USER } from "@xboard/api-client";
import {
  useSession,
  useRoute,
  Shell,
  AuthScreen,
  Loading,
  Alert,
  Button,
  type NavItem,
} from "@xboard/ui";
import { KnowledgePage } from "./pages/Knowledge";
import { TasksPage } from "./pages/Tasks";
import { OverviewPage } from "./pages/Overview";
import { UsersPage } from "./pages/Users";
import { PlansPage, GroupsPage } from "./pages/Plans";
import { ServersPage } from "./pages/Servers";
import { NodeRoutesPage } from "./pages/NodeRoutes";
import { AppConfigPage } from "./pages/AppConfig";
import { MachinesPage } from "./pages/Machines";
import { RenewalCodesPage } from "./pages/RenewalCodes";
import {
  TrafficPage,
  NoticesPage,
  SettingsPage,
  AuditPage,
} from "./pages/Operations";

const nav: NavItem[] = [
  { path: "/", label: "运营总览", icon: "grid" },
  { path: "/users", label: "用户管理", icon: "users" },
  { path: "/renewal-codes", label: "续费码管理", icon: "gift" },
  { path: "/plans", label: "套餐管理", icon: "layers" },
  { path: "/servers", label: "节点管理", icon: "globe" },
  { path: "/node-routes", label: "节点路由", icon: "globe" },
  { path: "/node-telemetry", label: "节点监控", icon: "chart" },
  { path: "/subscription-templates", label: "订阅模板", icon: "layers" },
  { path: "/machines", label: "机器管理", icon: "globe" },
  { path: "/groups", label: "权限分组", icon: "shield" },
  { path: "/knowledge", label: "知识库", icon: "layers" },
  { path: "/traffic", label: "流量统计", icon: "chart" },
  { path: "/notices", label: "公告管理", icon: "bell" },
  { path: "/tasks", label: "后台任务", icon: "refresh" },
  { path: "/settings", label: "系统设置", icon: "settings" },
  { path: "/app-config", label: "客户端配置", icon: "settings" },
  { path: "/audit", label: "操作审计", icon: "shield" },
];
export function App() {
  const session = useSession(),
    { path, navigate } = useRoute("/admin");
  if (session.loading) return <Loading />;
  if (session.error && !session.user)
    return (
      <div className="access-screen">
        <Alert>{session.error}</Alert>
        <Button
          onClick={() => {
            void session.refresh();
          }}
        >
          重新连接
        </Button>
      </div>
    );
  if (!session.user)
    return (
      <AuthScreen
        admin
        onAuthenticated={session.setUser}
        initialNotice={session.notice}
      />
    );
  if (!session.user.is_admin)
    return (
      <div className="access-screen">
        <h1>需要管理员权限</h1>
        <Alert>当前账户没有访问管理控制台的权限。</Alert>
        <Button
          className="section-gap"
          onClick={() => {
            void api.post(USER + "/logout").then(() => session.setUser(null));
          }}
        >
          使用其他账户登录
        </Button>
      </div>
    );
  const currentPath = nav.some((item) => item.path === path) ? path : "/";
  const content =
    currentPath === "/renewal-codes" ? (
      <RenewalCodesPage />
    ) : currentPath === "/users" ? (
      <UsersPage currentUserId={session.user.id} />
    ) : currentPath === "/plans" ? (
      <PlansPage />
    ) : currentPath === "/servers" ? (
      <ServersPage />
    ) : currentPath === "/node-routes" ? (
      <NodeRoutesPage />
    ) : currentPath === "/node-telemetry" ? (
      <NodeTelemetryPage />
    ) : currentPath === "/subscription-templates" ? (
      <SubscriptionTemplatesPage />
    ) : currentPath === "/machines" ? (
      <MachinesPage />
    ) : currentPath === "/groups" ? (
      <GroupsPage />
    ) : currentPath === "/knowledge" ? (
      <KnowledgePage />
    ) : currentPath === "/traffic" ? (
      <TrafficPage />
    ) : currentPath === "/notices" ? (
      <NoticesPage />
    ) : currentPath === "/tasks" ? (
      <TasksPage />
    ) : currentPath === "/settings" ? (
      <SettingsPage />
    ) : currentPath === "/app-config" ? (
      <AppConfigPage />
    ) : currentPath === "/audit" ? (
      <AuditPage />
    ) : (
      <OverviewPage navigate={navigate} />
    );
  return (
    <Shell
      admin
      basePath="/admin"
      nav={nav}
      path={currentPath}
      navigate={navigate}
      user={session.user}
      onLogout={async () => {
        await api.post(USER + "/logout");
        session.setUser(null);
      }}
    >
      {content}
    </Shell>
  );
}
