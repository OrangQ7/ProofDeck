import { Component, type ReactNode } from "react";

// A stale or interrupted lazy import must not take down the rest of the workspace.
export function ModuleFailure({zh, embedded=false}:{zh:boolean;embedded?:boolean}) {
  return <section className="panel" role="alert" style={{padding:24,margin:"20px auto",maxWidth:650}}>
    <strong>{zh?"此页面暂时无法打开":"This view could not open"}</strong>
    <p>{embedded
      ? zh?"你可以切换到其他页面。请先保存修改，再刷新重试。":"Other views are available. Save any changes before reloading."
      : zh?"请检查网络连接，再刷新重试。":"Check your connection and reload to try again."}</p>
    <button type="button" className="btn-secondary" onClick={()=>window.location.reload()}>{zh?"刷新页面":"Reload page"}</button>
  </section>;
}

type Props = {zh:boolean;children:ReactNode;view?:string};
export class ModuleBoundary extends Component<Props,{failed:boolean}> {
  state = {failed:false};
  static getDerivedStateFromError() { return {failed:true}; }
  componentDidUpdate(previous:Props) {
    if (this.state.failed && previous.view!==this.props.view) this.setState({failed:false});
  }
  render() {
    return this.state.failed
      ? <ModuleFailure zh={this.props.zh} embedded={Boolean(this.props.view)}/>
      : this.props.children;
  }
}
