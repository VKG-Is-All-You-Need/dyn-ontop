import type { LocalizedText } from '../ontology-guide-catalog'
import type { OntologyWorkbenchModule, OntologyWorkbenchTab } from '../ontology-ui-bridge'

export type OntologyHomeStep = {
  id: 'model' | 'data' | 'explore' | 'act'
  title: LocalizedText
  description: LocalizedText
  module: OntologyWorkbenchModule
  tab?: OntologyWorkbenchTab
}

export const ONTOLOGY_HOME_STEPS: readonly OntologyHomeStep[] = [
  {
    id: 'model',
    title: { zh: '定义业务对象', en: 'Define business objects' },
    description: {
      zh: '画出设备、订单、客户这类对象，以及它们的属性和关系。',
      en: 'Draw objects such as equipment, orders or customers, with their fields and links.'
    },
    module: 'ontology',
    tab: 'modeler'
  },
  {
    id: 'data',
    title: { zh: '接入数据', en: 'Connect data' },
    description: {
      zh: '连接数据库，或上传 CSV、PDF、Word 和 RDF 资料。',
      en: 'Connect a database, or upload CSV, PDF, Word and RDF sources.'
    },
    module: 'sources'
  },
  {
    id: 'explore',
    title: { zh: '浏览图谱', en: 'Explore the graph' },
    description: {
      zh: '点选对象，沿着关系查看上下游，再用 SPARQL 提问。',
      en: 'Select an object, follow its links, then ask questions with SPARQL.'
    },
    module: 'ontology',
    tab: 'graph'
  },
  {
    id: 'act',
    title: { zh: '定义动作', en: 'Define actions' },
    description: {
      zh: '把审批、派单等操作写成有条件检查和记录的动作。',
      en: 'Turn approvals or dispatches into actions with checks and a record.'
    },
    module: 'actions'
  }
]

export type OntologyHomeIdea = { id: string; title: LocalizedText; brief: LocalizedText }

export const ONTOLOGY_HOME_IDEAS: readonly OntologyHomeIdea[] = [
  {
    id: 'maintenance',
    title: { zh: '设备维保', en: 'Equipment maintenance' },
    brief: {
      zh: '管理设备、场站、服务商和维修工单。想知道哪些设备快到保养期、由谁负责，并能派单和关闭工单。',
      en: 'Track equipment, sites, contractors and work orders. Show what is due for service and who is responsible, and let people dispatch and close work orders.'
    }
  },
  {
    id: 'orders',
    title: { zh: '订单审批', en: 'Order approval' },
    brief: {
      zh: '管理客户、订单、商品和审批人。想按金额和客户等级判断订单能否批准，并能批准或退回订单。',
      en: 'Track customers, orders, products and approvers. Decide by amount and customer tier whether an order can be approved, and approve or return it.'
    }
  },
  {
    id: 'inventory',
    title: { zh: '库存补货', en: 'Inventory replenishment' },
    brief: {
      zh: '管理仓库、物料、供应商和采购单。想找出低于安全库存的物料及可选供应商，并能发起补货。',
      en: 'Track warehouses, materials, suppliers and purchase orders. Find materials below safety stock and their possible suppliers, and start a replenishment.'
    }
  },
  {
    id: 'inspection',
    title: { zh: '桥梁巡检', en: 'Bridge inspection' },
    brief: {
      zh: '管理桥梁、构件、巡检记录和病害。想追踪病害出现在哪个构件、严重程度如何变化，并能安排复检。',
      en: 'Track bridges, components, inspections and defects. Follow which component a defect is on and how its severity changes, and schedule a re-inspection.'
    }
  },
  {
    id: 'literature',
    title: { zh: '科研文献', en: 'Research literature' },
    brief: {
      zh: '管理论文、作者、方法、数据集和实验结果。想比较同一数据集上不同方法的结果，并追溯结论出自哪篇论文。',
      en: 'Track papers, authors, methods, datasets and results. Compare methods on the same dataset and trace each claim to its paper.'
    }
  }
]

const DRAFT_MARKER: LocalizedText = {
  zh: '请为当前项目起草一个动态本体。',
  en: 'Draft a dynamic ontology for this project.'
}

/** Ask for a plan first; the propose tools only stage drafts, and publishing stays with the user. */
export function ontologyIdeaPrompt(idea: string, chinese: boolean): { prompt: string; marker: string } {
  const brief = idea.trim()
  return chinese
    ? {
        marker: DRAFT_MARKER.zh,
        prompt: `${DRAFT_MARKER.zh}

业务场景：${brief}

1. 先调用 workspace_info 和 workspace_ontology_inspect 查看项目现状。
2. 列出建议的对象类型、属性、关系和可执行动作，用一句话说明各自的用途，等我确认。
3. 我确认后，用 workspace_ontology_propose 暂存本体草稿，用 workspace_function_action_propose 暂存动作草稿。不要发布，暂存好后提醒我点输入框上方的“一键发布”。`
      }
    : {
        marker: DRAFT_MARKER.en,
        prompt: `${DRAFT_MARKER.en}

Scenario: ${brief}

1. Call workspace_info and workspace_ontology_inspect to see what the project already has.
2. List the object types, fields, links and actions you suggest, with one sentence on what each is for, and wait for my confirmation.
3. After I confirm, stage the ontology with workspace_ontology_propose and the actions with workspace_function_action_propose. Do not publish. Once staged, remind me to click Publish above the chat box.`
      }
}
