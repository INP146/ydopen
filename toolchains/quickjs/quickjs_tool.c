/* Host-only bytecode compiler/inspector for QuickJS 2020-07-05.
 * Built with the upstream MIT-licensed source; never evaluates inspected code.
 */
#define DUMP_BYTECODE 0
#include "quickjs.c"
#undef malloc
#undef free
#undef realloc

static int js_module_dummy_init(JSContext *ctx, JSModuleDef *m) {
    (void)ctx;
    (void)m;
    return 0;
}

static JSModuleDef *compile_only_module_loader(JSContext *ctx, const char *module_name, void *opaque) {
    (void)opaque;
    return JS_NewCModule(ctx, module_name, js_module_dummy_init);
}

static void inspect_value(JSContext *ctx, JSValueConst value) {
    int tag = JS_VALUE_GET_TAG(value);
    if (tag == JS_TAG_MODULE) {
        JSModuleDef *module = JS_VALUE_GET_PTR(value);
        for (int i = 0; i < module->req_module_entries_count; i++) {
            printf("IMPORT "); print_atom(ctx, module->req_module_entries[i].module_name); printf("\n");
        }
        for (int i = 0; i < module->export_entries_count; i++) {
            printf("EXPORT "); print_atom(ctx, module->export_entries[i].export_name); printf("\n");
        }
        inspect_value(ctx, module->func_obj);
    } else if (tag == JS_TAG_FUNCTION_BYTECODE) {
        JSFunctionBytecode *function = JS_VALUE_GET_PTR(value);
        js_dump_function_bytecode(ctx, function);
        for (int i = 0; i < function->cpool_count; i++)
            inspect_value(ctx, function->cpool[i]);
    }
}

int main(int argc, char **argv) {
    if (argc < 3 || (strcmp(argv[1], "compile") && strcmp(argv[1], "inspect"))) {
        fprintf(stderr, "Usage: %s compile INPUT OUTPUT | inspect INPUT\n", argv[0]);
        return 2;
    }
    int compile = !strcmp(argv[1], "compile");
    if (compile && argc != 4) return 2;
    FILE *input = fopen(argv[2], "rb");
    if (!input) { perror(argv[2]); return 1; }
    fseek(input, 0, SEEK_END);
    long size = ftell(input);
    rewind(input);
    if (size < 0 || size > 16 * 1024 * 1024) { fclose(input); return 1; }
    uint8_t *bytes = calloc((size_t)size + 1, 1);
    if (!bytes || fread(bytes, 1, size, input) != (size_t)size) {
        fclose(input); free(bytes); return 1;
    }
    fclose(input);
    JSRuntime *rt = JS_NewRuntime();
    JS_SetMemoryLimit(rt, 64 * 1024 * 1024);
    JS_SetModuleLoaderFunc(rt, NULL, compile_only_module_loader, NULL);
    JSContext *ctx = JS_NewContext(rt);
    JSValue value = compile
        ? JS_Eval(ctx, (char *)bytes, size, argv[2], JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY)
        : JS_ReadObject(ctx, bytes, size, JS_READ_OBJ_BYTECODE);
    int status = 0;
    if (JS_IsException(value)) {
        JSValue exception = JS_GetException(ctx);
        const char *message = JS_ToCString(ctx, exception);
        fprintf(stderr, "%s\n", message ? message : "QuickJS error");
        JS_FreeCString(ctx, message);
        JS_FreeValue(ctx, exception);
        status = 1;
    } else if (compile) {
        size_t length;
        uint8_t *output = JS_WriteObject(ctx, &length, value, JS_WRITE_OBJ_BYTECODE);
        FILE *file = output ? fopen(argv[3], "wb") : NULL;
        if (!file) { perror(argv[3]); status = 1; }
        else { if (fwrite(output, 1, length, file) != length) status = 1; fclose(file); }
        js_free(ctx, output);
    } else {
        inspect_value(ctx, value);
    }
    JS_FreeValue(ctx, value);
    JS_FreeContext(ctx);
    JS_FreeRuntime(rt);
    free(bytes);
    return status;
}
