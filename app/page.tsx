import { AppMonitor } from "./account/trace-panel";
import { AccountGate } from "./account/gate";
import { passwordRecoveryEnabled, phoneOnly } from "./account/site";

export default function App() {
  if (phoneOnly()) return <a href="/mobile-check.html">手机兼容性自测</a>;
  return (
    <>
      <AppMonitor />
      <AccountGate allowRecovery={passwordRecoveryEnabled()} />
    </>
  );
}
