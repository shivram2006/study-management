from django.urls import path
from django.http import FileResponse, Http404
from chat import views
import os

def serve_sw(request):
    """Serve service worker from root scope (required for SW to work site-wide)."""
    sw_path = os.path.join(os.path.dirname(os.path.dirname(__file__)), 'static', 'js', 'sw.js')
    if not os.path.exists(sw_path):
        raise Http404
    return FileResponse(open(sw_path, 'rb'), content_type='application/javascript',
                        headers={'Service-Worker-Allowed': '/'})

urlpatterns = [
    path('', views.index, name='index'),
    path('static/js/sw.js', serve_sw, name='sw'),
]
