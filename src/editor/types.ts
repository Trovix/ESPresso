import type { Node } from '@xyflow/react';
import type { LayoutNode, Phase, DataType } from '../model';
export type View =
  | 'canvas'
  | 'task'
  | 'struct'
  | 'libraries'
  | 'templates'
  | 'config'
  | 'types'
  | 'export';
export type StepSelection = { phase: Phase; id: string };
export type FlowData = {
  node: LayoutNode;
  showSteps: boolean;
  showDatapoints: boolean;
  imported: boolean;
  lockedSteps: string[];
  types: DataType[];
  edit: (id: string) => void;
  step: (taskId: string, phase: Phase, id: string) => void;
};
export type FlowNode = Node<FlowData>;
