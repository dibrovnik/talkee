import { Component, type ErrorInfo, type ReactNode } from "react";
import { logError } from "../lib/logger";
import { Button } from "../ui/Button";

interface AppErrorBoundaryProps {
  children: ReactNode;
}

interface AppErrorBoundaryState {
  error: Error | null;
}

/**
 * Last-resort surface for the settings window. A render error in one tab must
 * not leave a blank native window with no way back.
 */
export class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  state: AppErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): AppErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    void logError("UI", `${error.message}\n${info.componentStack ?? ""}`);
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children;

    return (
      <div className="app-root ui-crash">
        <div className="ui-crash__panel">
          <div className="ui-crash__title">Что-то пошло не так</div>
          <p className="ui-crash__desc">
            Интерфейс перехватил ошибку. Записи и настройки сохранены — перезагрузите окно, чтобы
            продолжить.
          </p>
          <Button variant="primary" onClick={() => window.location.reload()}>
            Перезагрузить
          </Button>
        </div>
      </div>
    );
  }
}
