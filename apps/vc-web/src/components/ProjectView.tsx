import { Component, lazy, Suspense, type ComponentProps } from "react";
import { LoadFailure } from "./LoadFailure";

const load = () => lazy(async () => ({default:(await import("./DealWorkspace")).DealWorkspace}));
const Workspace = load();
type Props = ComponentProps<typeof Workspace>;

// A failed chunk request must leave the project list and retry reachable.
export class DealWorkspace extends Component<Props> {
  state = { failed: false, View: Workspace };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    const { View, failed } = this.state;
    const { locale, onBack } = this.props;
    if (failed) return <LoadFailure error={undefined} locale={locale} onBack={onBack}
      retry={() => this.setState({failed:false, View:load()})}/>;
    return <Suspense fallback={<p role="status" className="case-wait">{locale==="zh" ? "正在打开项目…" : "Opening project…"}</p>}>
      <View {...this.props}/>
    </Suspense>;
  }
}
