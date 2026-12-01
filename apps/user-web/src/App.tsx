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
import { Dashboard } from "./pages/Dashboard";
import { Subscription } from "./pages/Subscription";
import { Knowledge } from "./pages/Knowledge";
import { Traffic } from "./pages/Traffic";
import { Nodes } from "./pages/Nodes";
import { Notices } from "./pages/Notices";
import { Profile } from "./pages/Profile";
import { Renewal } from "./pages/Renewal";
import { NoticePopups } from "./NoticePopups";

const nav: NavItem[] = [
  { path: "/", label: "仪表盘", icon: "grid" },
  { path: "/knowledge", label: "使用文档", icon: "layers" },
  { path: "/subscription", label: "我的订阅", icon: "globe", group: "订阅" },
  { path: "/node", label: "节点列表", icon: "shield", group: "订阅" },
  { path: "/renewal", label: "兑换续费", icon: "gift", group: "订阅" },
  { path: "/profile", label: "个人中心", icon: "users", group: "用户" },
  { path: "/traffic", label: "流量明细", icon: "chart", group: "用户" },
  { path: "/notices", label: "公告", icon: "bell", group: "用户" },
];
export function App() {
  const session = useSession(),
    { path, navigate } = useRoute();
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
        onAuthenticated={session.setUser}
        initialNotice={session.notice}
      />
    );
  const user = session.user,
    currentPath = nav.some((item) => item.path === path) ? path : "/";
  const content =
    currentPath === "/renewal" ? (
      <Renewal user={user} onChange={session.refresh} />
    ) : currentPath === "/subscription" ? (
      <Subscription
        user={user}
        onChange={session.refresh}
        navigate={navigate}
      />
    ) : currentPath === "/node" ? (
      <Nodes />
    ) : currentPath === "/traffic" ? (
      <Traffic user={user} onChange={session.refresh} />
    ) : currentPath === "/knowledge" ? (
      <Knowledge />
    ) : currentPath === "/notices" ? (
      <Notices />
    ) : currentPath === "/profile" ? (
      <Profile
        user={user}
        onSignedOut={session.endSession}
        navigate={navigate}
      />
    ) : (
      <Dashboard user={user} navigate={navigate} />
    );
  return (
    <Shell
      nav={nav}
      path={currentPath}
      navigate={navigate}
      user={user}
      onLogout={async () => {
        await api.post(USER + "/logout");
        session.setUser(null);
      }}
    >
      {session.error && <Alert>{session.error}</Alert>}
      {content}
      <NoticePopups key={user.id} userId={user.id} path={currentPath} />
    </Shell>
  );
}
