const noVoidPromise = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      rejection:
        "Do not erase a Promise with void; await, return, or attach an explicit rejection handler without void.",
    },
  },
  create(context) {
    const services = context.sourceCode.parserServices;
    const checker = services.program.getTypeChecker();
    return {
      UnaryExpression(node) {
        if (node.operator !== "void") return;
        const expression = services.esTreeNodeToTSNodeMap.get(node.argument);
        const type = checker.getTypeAtLocation(expression);
        const types = type.isUnion() ? type.types : [type];
        if (
          types.some((item) => {
            const then = item.getProperty("then");
            return (
              then &&
              checker
                .getTypeOfSymbolAtLocation(then, expression)
                .getCallSignatures().length > 0
            );
          })
        )
          context.report({ node, messageId: "rejection" });
      },
    };
  },
};
export default noVoidPromise;

function empty(block) {
  return (
    block.type === "BlockStatement" &&
    block.body.every((statement) => statement.type === "EmptyStatement")
  );
}

function discards(expression) {
  return (
    (expression?.type === "Identifier" && expression.name === "undefined") ||
    (expression?.type === "UnaryExpression" &&
      expression.operator === "void" &&
      expression.argument.type === "Literal" &&
      expression.argument.value === 0)
  );
}

export const noDiscardedRejection = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      rejection:
        "Handle or report the failure, or call a named helper for intentional best-effort work (docs/project-guardrails.md#typed-asynchronous-work).",
    },
  },
  create(context) {
    const report = (node) => context.report({ node, messageId: "rejection" });
    return {
      CatchClause(node) {
        if (empty(node.body)) report(node);
      },
      CallExpression({ callee, arguments: args }) {
        if (callee.type !== "MemberExpression") return;
        const property = callee.property;
        const method = callee.computed ? property.value : property.name;
        const handler =
          method === "catch"
            ? args[0]
            : method === "then"
              ? args[1]
              : undefined;
        if (
          handler?.type !== "ArrowFunctionExpression" &&
          handler?.type !== "FunctionExpression"
        )
          return;
        const body = handler.body;
        if (empty(body)) report(handler);
        else if (method === "catch") {
          const statement =
            body.type === "BlockStatement" && body.body.length === 1
              ? body.body[0]
              : undefined;
          if (
            discards(body) ||
            (statement?.type === "ReturnStatement" &&
              (!statement.argument || discards(statement.argument)))
          )
            report(handler);
        }
      },
    };
  },
};
