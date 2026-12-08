#include <expat.h>
#include <stdio.h>
#include <string.h>

static void XMLCALL record_root(void *data, const XML_Char *name,
                                const XML_Char **attributes) {
    (void)attributes;
    if (name[0] == 's' && name[1] == 'v' && name[2] == 'g' && name[3] == 0)
        ++*(int *)data;
}

int main(void) {
    const char document[] = "<svg><title>Docmost</title></svg>";
    XML_Parser parser = XML_ParserCreate(NULL);
    if (parser == NULL)
        return 1;
    int roots = 0;
    XML_SetUserData(parser, &roots);
    XML_SetStartElementHandler(parser, record_root);
    enum XML_Status status = XML_Parse(parser, document, sizeof(document) - 1, 1);
    XML_ParserFree(parser);
    XML_Expat_Version version = XML_ExpatVersionInfo();
    printf("Expat %d.%d.%d XML_Char bytes=%zu roots=%d\n",
           version.major, version.minor, version.micro, sizeof(XML_Char), roots);
    return status == XML_STATUS_OK && roots == 1 ? 0 : 1;
}
