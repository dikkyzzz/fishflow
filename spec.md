# TaskFlow — Development Instructions

Build a production-ready Windows desktop task management widget called **TaskFlow**.

## Product Goal

Create a lightweight floating desktop application featuring a three-column Kanban board:

1. To Do
2. In Progress
3. Done

The primary interaction must be drag and drop. Users should be able to move tasks between columns naturally, with immediate status updates and persistent storage.

## Technology Stack

- Tauri 2
- React
- TypeScript
- Vite
- Tailwind CSS
- shadcn/ui
- dnd-kit
- Zustand
- SQLite
- Framer Motion

## Design Direction

Create a clean, modern, minimalist interface.

Use:
- Bright theme as the default.
- White and neutral gray surfaces.
- Subtle borders and shadows.
- Consistent rounded corners.
- Excellent typography and spacing.
- Smooth animations.
- Minimal decorative elements.

Avoid:
- Unnecessary gradients.
- Excessive glassmorphism.
- Excessive icons.
- Overcomplicated dashboards.
- Generic AI-generated SaaS aesthetics.

## Core Requirements

1. Implement three Kanban columns.
2. Implement functional cross-column drag and drop.
3. Support sorting tasks within each column.
4. Implement task creation, editing, and deletion.
5. Implement task priorities and deadlines.
6. Persist all task data using SQLite.
7. Persist column ordering and task positions.
8. Implement a task detail interface.
9. Implement search and filtering.
10. Implement progress summary.
11. Implement Light, Dark, and System themes.
12. Implement floating window behavior.
13. Implement Windows system tray integration.
14. Implement configurable Always on Top.
15. Implement Launch on Startup.

## Important UX Requirements

- Dragging must feel smooth and responsive.
- Display a clear drop target.
- Show a drag overlay.
- Prevent accidental task deletion.
- Provide immediate feedback after task movement.
- Preserve task ordering after restarting the application.
- Ensure all interactive elements have proper hover and focus states.
- Support mouse, touchpad, and touchscreen interactions.

## Architecture

Keep the application modular.

Separate:
- UI components.
- Task management logic.
- Drag and drop logic.
- State management.
- Database operations.
- Desktop-specific functionality.
- Application settings.

Use TypeScript types consistently.

## Development Strategy

Build in incremental phases:

Phase 1: Application shell, Kanban layout, task CRUD, drag and drop, SQLite persistence.

Phase 2: Priorities, deadlines, search, filtering, progress summary, settings.

Phase 3: Windows integration, system tray, startup behavior, notifications, packaging.

Do not create mock functionality for core features. Implement working functionality with persistent data.

Start by establishing the application architecture and building a polished, functional MVP before implementing secondary features.

The final deliverable must be a working Windows desktop application that can be packaged into an installer.