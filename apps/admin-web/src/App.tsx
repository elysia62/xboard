import { NodeTelemetryPage } from "./pages/NodeTelemetry";
import { NavigationSearch } from "./pages/NavigationSearch";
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
import "./pages/AdminPages.css";
import { RenewalCodesPage } from "./pages/RenewalCodes";
import {
  TrafficPage,
  NoticesPage,
  SettingsPage,
  AuditPage,
} from "./pages/Operations";

const nav: NavItem[] = [
  { path: "/", label: "仪表盘", icon: "grid" },
  {
    path: "/settings",
    label: "系统配置",
    icon: "settings",
    group: "系统管理",
    groupIcon: "settings",
  },
  { path: "/notices", label: "公告管理", icon: "bell", group: "系统管理" },
  {
    path: "/knowledge",
    label: "知识库管理",
    icon: "layers",
    group: "系统管理",
  },
  {
    path: "/app-config",
    label: "客户端配置",
    icon: "settings",
    group: "系统管理",
  },
  {
    path: "/machines",
    label: "服务器管理",
    icon: "globe",
    group: "节点管理",
    groupIcon: "globe",
  },
  { path: "/servers", label: "节点管理", icon: "globe", group: "节点管理" },
  { path: "/groups", label: "权限组管理", icon: "shield", group: "节点管理" },
  { path: "/node-routes", label: "路由管理", icon: "globe", group: "节点管理" },
  {
    path: "/node-telemetry",
    label: "节点监控",
    icon: "chart",
    group: "节点管理",
  },
  {
    path: "/plans",
    label: "套餐管理",
    icon: "layers",
    group: "订阅管理",
    groupIcon: "layers",
  },
  {
    path: "/renewal-codes",
    label: "续费码管理",
    icon: "gift",
    group: "订阅管理",
  },
  {
    path: "/subscription-templates",
    label: "订阅模板",
    icon: "layers",
    group: "订阅管理",
  },
  {
    path: "/users",
    label: "用户管理",
    icon: "users",
    group: "用户管理",
    groupIcon: "users",
  },
  {
    path: "/traffic",
    label: "流量统计",
    icon: "chart",
    group: "运行管理",
    groupIcon: "chart",
  },
  { path: "/tasks", label: "后台任务", icon: "refresh", group: "运行管理" },
  { path: "/audit", label: "操作审计", icon: "shield", group: "运行管理" },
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
      headerContent={<NavigationSearch items={nav} navigate={navigate} />}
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
      <div className="admin-page" data-page={currentPath}>
        {content}
      </div>
    </Shell>
  );
}
